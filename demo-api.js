/* سفرة — نسخة تجريبية ثابتة تعمل من المتصفح بدون سيرفر.
   كل نداءات /api بتتنفذ هنا على بيانات تجريبية محفوظة، والتغييرات في localStorage. */
(function () {
  'use strict';
  var FIX = window.__DEMO_FIXTURES__ || {};
  var LOGINS = window.__DEMO_LOGINS__ || {};
  var KEY = 'sofra_demo_v1';
  var origFetch = window.fetch.bind(window);

  var state = { session: null, added: {}, updated: {}, removed: {}, orders: {}, tables: {}, extra: {}, seq: 1000 };
  try {
    var saved = localStorage.getItem(KEY);
    if (saved) state = Object.assign(state, JSON.parse(saved));
  } catch (e) { /* التخزين مقفول */ }

  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }
  function clone(v) { return v === undefined ? v : JSON.parse(JSON.stringify(v)); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function now() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function isoNow() { return new Date().toISOString(); }
  function nextSeq() { state.seq += 1; save(); return state.seq; }

  var misses = [];

  function fixtureBody(method, path) {
    var f = FIX[method + ' ' + path];
    return f ? f.body : null;
  }

  /* ---------- نسخة البيانات + التعديلات ---------- */
  function overlay(path, value) {
    var added = state.added[path] || [];
    var updated = state.updated[path] || {};
    var removed = state.removed[path] || [];
    function walk(node) {
      if (!node || typeof node !== 'object') return node;
      if (Array.isArray(node)) {
        var out = [];
        node.forEach(function (item) {
          if (item && typeof item === 'object' && item.id !== undefined) {
            if (removed.indexOf(item.id) >= 0) return;
            out.push(updated[item.id] ? Object.assign({}, item, updated[item.id]) : item);
          } else out.push(item);
        });
        added.forEach(function (item) { out.push(updated[item.id] ? Object.assign({}, item, updated[item.id]) : item); });
        return out;
      }
      var copy = {};
      Object.keys(node).forEach(function (k) { copy[k] = walk(node[k]); });
      return copy;
    }
    return walk(clone(value));
  }

  function listKeyOf(data) {
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data)) return null;
    var keys = Object.keys(data);
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(data[keys[i]])) return keys[i];
    }
    return null;
  }

  function listOf(path) {
    var base = fixtureBody('GET', path);
    if (!base) return [];
    var data = overlay('GET ' + path, base);
    var k = listKeyOf(data);
    if (k) return data[k];
    return Array.isArray(data) ? data : [];
  }

  function addItem(path, item) { (state.added[path] = state.added[path] || []).unshift(item); save(); }
  function updateItem(path, id, patch) {
    state.updated[path] = state.updated[path] || {};
    state.updated[path][id] = Object.assign({}, state.updated[path][id] || {}, patch);
    save();
  }
  function removeItem(path, id) {
    var added = state.added[path] || [];
    var idx = added.findIndex(function (x) { return String(x.id) === String(id); });
    if (idx >= 0) added.splice(idx, 1);
    else (state.removed[path] = state.removed[path] || []).push(id);
    save();
  }

  function maxId(path) {
    var max = 0;
    listOf(path).forEach(function (x) { if (Number(x.id) > max) max = Number(x.id); });
    return max;
  }

  /* ---------- فلترة ---------- */
  function filterList(data, params) {
    if (!data || typeof data !== 'object') return data;
    var k = listKeyOf(data);
    var arr = k ? data[k] : (Array.isArray(data) ? data : null);
    if (!Array.isArray(arr)) return data;
    var out = arr.slice();
    var status = params.get('status');
    if (status) {
      var want = status.split(',').map(function (s) { return s.trim(); });
      out = out.filter(function (x) { return want.indexOf(x.status) >= 0; });
    }
    var q = (params.get('q') || params.get('search') || '').trim();
    if (q) {
      var low = q.toLowerCase();
      out = out.filter(function (item) {
        return Object.keys(item).some(function (kk) {
          var v = item[kk];
          return (typeof v === 'string' || typeof v === 'number') && String(v).toLowerCase().indexOf(low) >= 0;
        });
      });
    }
    var limit = parseInt(params.get('limit') || params.get('per_page') || '', 10);
    if (limit > 0 && out.length > limit) out = out.slice(0, limit);
    if (k) { var copy = Object.assign({}, data); copy[k] = out; return copy; }
    return out;
  }

  /* ---------- الطلبات ---------- */
  function orderDetail(id) {
    if (state.orders[id]) return state.orders[id];
    var rec = fixtureBody('GET', '/api/orders/' + id);
    if (rec && rec.order) return rec;
    var fromList = listOf('/api/orders').filter(function (o) { return String(o.id) === String(id); })[0];
    if (fromList) return { order: Object.assign({}, fromList, { items: [], payments: [] }) };
    return null;
  }

  function fullOrder(detail) {
    return { order: Object.assign({}, detail.order, { items: detail.items || [], payments: detail.payments || [] }) };
  }

  function recalc(order) {
    var subtotal = 0;
    (order.items || []).forEach(function (it) { if (it.status !== 'void') subtotal += Number(it.price) * Number(it.qty); });
    order.subtotal = subtotal;
    var disc = Number(order.discount_amount || 0);
    var service = Number((subtotal * 0.0).toFixed(2));
    var taxRate = 0.14;
    order.service = service;
    order.tax = Number(((subtotal - disc) * taxRate).toFixed(2));
    order.total = Number((subtotal - disc + order.tax + Number(order.delivery_fee || 0) + Number(order.tip || 0)).toFixed(2));
    return order;
  }

  function createOrder(payload) {
    var id = maxId('/api/orders') + 1;
    var no = 'SOF-' + (1135 + id);
    var order = {
      id: id, no: no, type: payload.type || 'takeaway', table_id: payload.table_id || null, customer_id: payload.customer_id || null,
      staff_id: state.session ? state.session.id : 1, shift_id: null, status: 'open', guests: Number(payload.guests || 1),
      subtotal: 0, discount: 0, discount_type: 'percent', discount_amount: 0, service: 0, tax: 0, delivery_fee: 0, tip: 0, total: 0,
      paid: 0, pay_method: null, note: payload.note || null, address: null, zone_id: null, created: isoNow(), closed_at: null,
      table_name: null, customer_name: null, staff_name: state.session ? state.session.name : 'مدير',
    };
    var table = payload.table_id ? listOf('/api/tables').filter(function (t) { return String(t.id) === String(payload.table_id); })[0] : null;
    if (table) { order.table_name = table.name; updateItem('/api/tables', table.id, { status: 'busy', open_order: no, open_total: 0 }); }
    var detail = { order: order, items: [], payments: [] };
    state.orders[id] = detail;
    save();
    return detail;
  }

  function addOrderItem(id, payload) {
    var detail = orderDetail(id);
    if (!detail) return null;
    var item = listOf('/api/items').filter(function (x) { return String(x.id) === String(payload.item_id); })[0];
    if (!item) return null;
    var qty = Number(payload.qty || 1);
    var line = {
      id: nextSeq(), order_id: Number(id), item_id: item.id, name: item.name, qty: qty, price: item.price, cost: item.cost,
      note: payload.note || null, mods: payload.mods || [], status: 'new', station: item.station || 'hot', created: isoNow(),
    };
    detail.items.push(line);
    recalc(detail.order);
    state.orders[id] = detail;
    if (detail.order.table_id) updateItem('/api/tables', detail.order.table_id, { open_total: detail.order.total });
    save();
    return detail;
  }

  function payOrder(id, payload) {
    var detail = orderDetail(id);
    if (!detail) return null;
    var amount = Number(payload.amount || detail.order.total);
    detail.order.paid = amount;
    detail.order.pay_method = payload.method || 'cash';
    detail.order.status = 'closed';
    detail.order.closed_at = isoNow();
    (detail.payments = detail.payments || []).push({ id: nextSeq(), order_id: Number(id), method: payload.method || 'cash', amount: amount, created: isoNow() });
    if (detail.order.table_id) updateItem('/api/tables', detail.order.table_id, { status: 'free', open_order: null, open_total: null });
    state.orders[id] = detail;
    save();
    return detail;
  }

  function ordersList() {
    var base = fixtureBody('GET', '/api/orders');
    var data = base ? overlay('GET /api/orders', base) : { orders: [] };
    var k = listKeyOf(data) || 'orders';
    var list = data[k] || [];
    /* الطلبات المفتوحة اللي اتعملت هنا تظهر فوق */
    Object.keys(state.orders).forEach(function (id) {
      var o = state.orders[id].order;
      if (!list.some(function (x) { return String(x.id) === String(id); })) list.unshift(o);
    });
    var copy = Object.assign({}, data);
    copy[k] = list;
    return copy;
  }

  /* ---------- الراوتر ---------- */
  function handle(method, url, payload) {
    var path = url.pathname.replace(/\/+$/, '') || '/';
    var params = url.searchParams;
    if (path.indexOf('/api') === 0) path = path.slice(4) || '/';
    var body = payload || {};

    /* الجلسة */
    if (method === 'POST' && path === '/login') {
      var accounts = { admin: 'admin123', manager: '1234', cashier: '1234', waiter: '1234', kitchen: '1234', store: '1234' };
      var u = String(body.username || '').trim();
      if (accounts[u] && accounts[u] === String(body.password || '')) {
        state.session = (LOGINS[u] && LOGINS[u].user) || { id: 1, name: 'محمد إبراهيم', username: u, role: u === 'admin' ? 'owner' : u };
        save();
        return { status: 200, body: { user: state.session } };
      }
      return { status: 401, body: { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' } };
    }
    if (method === 'POST' && path === '/logout') { state.session = null; save(); return { status: 200, body: { ok: true } }; }
    if (path === '/me') {
      if (!state.session) return { status: 401, body: { error: 'غير مسجل الدخول' } };
      return { status: 200, body: { user: state.session } };
    }

    /* الطلبات */
    if (method === 'POST' && path === '/orders') return { status: 201, body: fullOrder(createOrder(body)) };
    var m = path.match(/^\/orders\/(\d+)$/);
    if (m) {
      var det = orderDetail(m[1]);
      if (!det) return { status: 404, body: { error: 'الطلب غير موجود' } };
      return { status: 200, body: fullOrder(det) };
    }
    m = path.match(/^\/orders\/(\d+)\/items$/);
    if (m && method === 'POST') {
      var added = addOrderItem(m[1], body);
      return added ? { status: 201, body: fullOrder(added) } : { status: 404, body: { error: 'الصنف غير موجود' } };
    }
    m = path.match(/^\/orders\/items\/(\d+)$/);
    if (m && (method === 'DELETE' || method === 'POST')) {
      Object.keys(state.orders).forEach(function (oid) {
        var d = state.orders[oid];
        d.items = (d.items || []).filter(function (it) { return String(it.id) !== String(m[1]); });
        recalc(d.order);
      });
      save();
      return { status: 200, body: { ok: true } };
    }
    m = path.match(/^\/orders\/(\d+)\/(pay|close|void|discount|tip|send|split)$/);
    if (m && method === 'POST') {
      var act = m[2];
      var d2 = orderDetail(m[1]);
      if (!d2) return { status: 404, body: { error: 'الطلب غير موجود' } };
      if (act === 'pay') { var paid = payOrder(m[1], body); return { status: 200, body: paid ? fullOrder(paid) : { error: 'الطلب غير موجود' } }; }
      if (act === 'discount') { d2.order.discount_amount = Number(body.amount || 0); recalc(d2.order); state.orders[m[1]] = d2; save(); return { status: 200, body: fullOrder(d2) }; }
      if (act === 'tip') { d2.order.tip = Number(body.amount || 0); recalc(d2.order); state.orders[m[1]] = d2; save(); return { status: 200, body: fullOrder(d2) }; }
      if (act === 'void') { d2.order.status = 'void'; state.orders[m[1]] = d2; save(); return { status: 200, body: fullOrder(d2) }; }
      if (act === 'close') { d2.order.status = 'closed'; d2.order.closed_at = isoNow(); state.orders[m[1]] = d2; save(); return { status: 200, body: fullOrder(d2) }; }
      d2.order.status = 'preparing';
      state.orders[m[1]] = d2; save();
      return { status: 200, body: fullOrder(d2) };
    }
    if (method === 'GET' && path === '/orders') return { status: 200, body: filterList(ordersList(), params) };

    /* الطاولات */
    m = path.match(/^\/tables\/(\d+)\/status$/);
    if (m && method === 'POST') {
      updateItem('/api/tables', m[1], { status: body.status });
      return { status: 200, body: { ok: true } };
    }

    /* تقفيل الوردية */
    m = path.match(/^\/shifts\/(\d+)\/close$/);
    if (m && method === 'POST') {
      state.extra.shift = null;
      save();
      return { status: 200, body: { ok: true, shift: { id: Number(m[1]), closed_at: isoNow(), counted: body.counted } } };
    }
    if (method === 'POST' && path === '/shifts/open') {
      var sh = { id: 1, staff: state.session ? state.session.name : 'مدير', opened: isoNow(), opening: Number(body.opening || 0), sales: 0, orders: 0 };
      state.extra.shift = sh; save();
      return { status: 200, body: { shift: sh } };
    }
    if (path === '/shifts/current') {
      var fx = fixtureBody('GET', '/api/shifts/current');
      if (state.extra.shift) return { status: 200, body: { shift: state.extra.shift } };
      return { status: 200, body: fx || { shift: null } };
    }

    /* إنشاء/تعديل/حذف عام */
    var collections = {
      '/items': 'GET /api/items', '/categories': 'GET /api/categories', '/customers': 'GET /api/customers',
      '/suppliers': 'GET /api/suppliers', '/tables': 'GET /api/tables', '/users': 'GET /api/users',
      '/reservations': 'GET /api/reservations', '/waitlist': 'GET /api/waitlist', '/coupons': 'GET /api/coupons',
      '/expenses': 'GET /api/expenses', '/ingredients': 'GET /api/ingredients', '/drivers': 'GET /api/drivers',
      '/zones': 'GET /api/zones', '/checklists': 'GET /api/checklists', '/counts': 'GET /api/counts',
      '/purchases': 'GET /api/purchases', '/waste': 'GET /api/waste', '/campaigns': 'GET /api/campaigns',
      '/announcements': 'GET /api/announcements', '/segments': 'GET /api/segments', '/referrals': 'GET /api/referrals',
      '/rota': 'GET /api/rota', '/deliveries': 'GET /api/deliveries', '/printers': 'GET /api/printers',
    };
    var segs = path.split('/').filter(Boolean);
    var collKey = '/' + (segs[0] || '');
    var idPart = segs[1];
    var collFixture = collections[collKey];
    if (collFixture && /^\d+$/.test(idPart || '')) {
      if (method === 'PUT' || method === 'PATCH') {
        updateItem(collFixture, idPart, body);
        var merged = listOf(collFixture).filter(function (x) { return String(x.id) === String(idPart); })[0] || body;
        return { status: 200, body: merged };
      }
      if (method === 'DELETE') { removeItem(collFixture, idPart); return { status: 200, body: { ok: true } }; }
      if (method === 'POST') { return { status: 200, body: { ok: true } }; }
    }
    if (collFixture && method === 'POST' && !idPart) {
      var item = Object.assign({}, body);
      item.id = maxId(collFixture) + 1;
      if (!item.created) item.created = isoNow();
      if (collKey === '/items') { item.active = item.active === undefined ? 1 : item.active; item.sold = 0; }
      addItem(collFixture, item);
      return { status: 201, body: Object.assign({}, item) };
    }

    /* قراءة */
    if (method === 'GET') {
      var exact = FIX['GET /api' + path];
      if (exact) return { status: exact.status, body: filterList(overlay('GET /api' + path, exact.body), params) };
      var keys = Object.keys(FIX);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (k.indexOf('GET ') !== 0) continue;
        var kp = k.slice(4);
        var re = new RegExp('^' + kp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\/\d+/g, '/\\d+') + '$');
        if (re.test('/api' + path)) {
          return { status: FIX[k].status, body: filterList(overlay(k, FIX[k].body), params) };
        }
      }
      misses.push('GET ' + path);
      return { status: 200, body: { items: [] } };
    }

    misses.push(method + ' ' + path);
    return { status: 200, body: { ok: true } };
  }

  window.fetch = function (input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    var method = ((init && init.method) || (input && input.method) || 'GET').toUpperCase();
    var url;
    try { url = new URL(rawUrl, location.href); } catch (e) { return origFetch(input, init); }
    if (url.origin !== location.origin) return origFetch(input, init);
    if (!/^\/api(\/|$)/.test(url.pathname)) return origFetch(input, init);
    var payload = null;
    if (init && init.body && typeof init.body === 'string') {
      try { payload = JSON.parse(init.body); } catch (e) { payload = null; }
    }
    var result;
    try { result = handle(method, url, payload); }
    catch (err) {
      if (window.console) console.error('[demo]', method, url.pathname, err);
      result = { status: 500, body: { error: 'خطأ في النسخة التجريبية' } };
    }
    return Promise.resolve(new Response(JSON.stringify(result.body === undefined ? {} : result.body), {
      status: result.status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
    }));
  };

  if (/[?&]debug=1/.test(location.search)) {
    window.__demoDebug = function () { return { misses: misses, session: state.session }; };
    setTimeout(function () {
      var box = document.createElement('div');
      box.style.cssText = 'position:fixed;bottom:8px;left:8px;z-index:99999;background:#111;color:#0f0;font:11px monospace;padding:6px;direction:ltr';
      box.textContent = 'demo api · misses: ' + misses.length;
      document.body.appendChild(box);
    }, 1500);
  }
  window.__demoReset = function () {
    state = { session: null, added: {}, updated: {}, removed: {}, orders: {}, tables: {}, extra: {}, seq: 1000 };
    save(); location.reload();
  };
})();

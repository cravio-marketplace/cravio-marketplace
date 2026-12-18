'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const { beforeEach, test } = require('node:test');

let authUserResponse;
let profileResponse;

const supabaseMock = {
    auth: { getUser: async () => authUserResponse },
    from: () => ({
        select() { return this; },
        eq() { return this; },
        maybeSingle: async () => profileResponse,
    }),
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase' && parent?.filename?.includes('/backend/src/')) {
        return supabaseMock;
    }
    return originalLoad.call(this, request, parent, isMain);
};

const { verifyAdmin, requireSuperAdmin } = require('../src/middleware/adminAuth');
Module._load = originalLoad;

function makeResponse() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

function makeRequest(token = 'test-access-token') {
    return { headers: token ? { authorization: `Bearer ${token}` } : {} };
}

beforeEach(() => {
    authUserResponse = { data: { user: { id: 'admin-user-1', email: 'admin@example.com' } }, error: null };
    profileResponse = {
        data: { user_id: 'admin-user-1', role: 'super_admin', status: 'active' },
        error: null,
    };
});

test('admin middleware rejects requests without a bearer token', async () => {
    const res = makeResponse();
    let nextCalled = false;
    await verifyAdmin(makeRequest(null), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test('admin middleware rejects invalid sessions', async () => {
    authUserResponse = { data: null, error: { message: 'Invalid token' } };
    const res = makeResponse();
    let nextCalled = false;
    await verifyAdmin(makeRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test('admin middleware rejects active support profiles', async () => {
    profileResponse = {
        data: { user_id: 'admin-user-1', role: 'support', status: 'active' },
        error: null,
    };
    const res = makeResponse();
    let nextCalled = false;
    await verifyAdmin(makeRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

test('admin middleware rejects suspended super-admin profiles', async () => {
    profileResponse = {
        data: { user_id: 'admin-user-1', role: 'super_admin', status: 'suspended' },
        error: null,
    };
    const res = makeResponse();
    let nextCalled = false;
    await verifyAdmin(makeRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

test('admin middleware allows only an active super-admin profile', async () => {
    const req = makeRequest();
    const res = makeResponse();
    let nextCalled = false;
    await verifyAdmin(req, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 200);
    assert.equal(nextCalled, true);
    assert.equal(req.admin.profile.role, 'super_admin');
});

test('super-admin guard rejects every non-super-admin profile', () => {
    const req = { admin: { profile: { role: 'support' } } };
    const res = makeResponse();
    let nextCalled = false;
    requireSuperAdmin(req, res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

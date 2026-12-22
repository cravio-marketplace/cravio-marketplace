'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const { beforeEach, test } = require('node:test');

let authResponse;
let authUserResponse;
let vendorResponse;

const supabaseMock = {
    authClient: { auth: { signInWithPassword: async () => authResponse } },
    auth: { getUser: async () => authUserResponse },
    from: () => ({
        select() { return this; },
        eq() { return this; },
        or() { return this; },
        single: async () => vendorResponse,
        maybeSingle: async () => vendorResponse,
    }),
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === '../config/supabase' && parent?.filename?.includes('/backend/src/')) {
        return supabaseMock;
    }
    return originalLoad.call(this, request, parent, isMain);
};

const { login } = require('../src/controllers/auth.controller');
const { verifyVendor } = require('../src/middleware/auth');
Module._load = originalLoad;

const approvedVendor = {
    id: 'vendor-1',
    verification_status: 'accepted',
    admin_suspended: false,
};

const confirmedAuth = {
    data: {
        user: { id: 'vendor-1', email_confirmed_at: '2026-01-01T00:00:00Z' },
        session: { access_token: 'test-access-token', refresh_token: 'test-refresh-token' },
    },
    error: null,
};

function makeResponse() {
    return {
        statusCode: 200,
        body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
}

function makeLoginRequest(body = { email: 'vendor@example.com', password: 'password123' }) {
    return { body };
}

function makeMiddlewareRequest(token = 'test-access-token') {
    return { headers: token ? { authorization: `Bearer ${token}` } : {} };
}

beforeEach(() => {
    authResponse = confirmedAuth;
    authUserResponse = { data: { user: { id: 'vendor-1' } }, error: null };
    vendorResponse = { data: { ...approvedVendor }, error: null };
});

test('login rejects missing credentials', async () => {
    const res = makeResponse();
    await login(makeLoginRequest({ email: '', password: '' }), res);
    assert.equal(res.statusCode, 400);
});

test('login rejects invalid credentials', async () => {
    authResponse = { data: null, error: { message: 'Invalid login credentials' } };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
});

test('login requires confirmed email', async () => {
    authResponse = { data: { user: { id: 'vendor-1', email_confirmed_at: null } }, error: null };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'EMAIL_NOT_VERIFIED');
});

test('login rejects users without a vendor profile', async () => {
    vendorResponse = { data: null, error: { message: 'No rows' } };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.match(res.body.error, /Not a registered vendor/);
});

test('login rejects suspended vendors even when accepted', async () => {
    vendorResponse = { data: { ...approvedVendor, admin_suspended: true }, error: null };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'VENDOR_SUSPENDED');
});

test('login rejects pending vendors', async () => {
    vendorResponse = { data: { ...approvedVendor, verification_status: 'pending' }, error: null };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.verification_status, 'pending');
});

test('login rejects rejected vendors', async () => {
    vendorResponse = {
        data: { ...approvedVendor, verification_status: 'rejected', rejected_reason: 'Invalid document' },
        error: null,
    };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.verification_status, 'rejected');
});

test('login rejects unknown verification states', async () => {
    vendorResponse = { data: { ...approvedVendor, verification_status: 'review' }, error: null };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.verification_status, 'review');
});

test('login resolves a legacy vendor linked to a student Auth identity', async () => {
    authResponse = {
        ...confirmedAuth,
        data: {
            ...confirmedAuth.data,
            user: { id: 'student-auth-uid', email_confirmed_at: '2026-01-01T00:00:00Z' },
        },
    };
    vendorResponse = {
        data: { ...approvedVendor, id: 'legacy-vendor-id', auth_user_id: 'student-auth-uid' },
        error: null,
    };
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.vendor.id, 'legacy-vendor-id');
    assert.equal(res.body.vendor.auth_user_id, 'student-auth-uid');
});

test('login allows an approved, unsuspended vendor', async () => {
    const res = makeResponse();
    await login(makeLoginRequest(), res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.token, 'test-access-token');
});

test('vendor middleware rejects requests without a bearer token', async () => {
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(null), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test('vendor middleware rejects invalid tokens', async () => {
    authUserResponse = { data: { user: null }, error: { message: 'Invalid token' } };
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test('vendor middleware rejects missing vendor profiles', async () => {
    vendorResponse = { data: null, error: { message: 'No rows' } };
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

test('vendor middleware rejects suspended vendors even when accepted', async () => {
    vendorResponse = { data: { ...approvedVendor, admin_suspended: true }, error: null };
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.code, 'VENDOR_SUSPENDED');
    assert.equal(nextCalled, false);
});

test('vendor middleware rejects pending vendors', async () => {
    vendorResponse = { data: { ...approvedVendor, verification_status: 'pending' }, error: null };
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

test('vendor middleware rejects rejected vendors', async () => {
    vendorResponse = { data: { ...approvedVendor, verification_status: 'rejected' }, error: null };
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(makeMiddlewareRequest(), res, () => { nextCalled = true; });
    assert.equal(res.statusCode, 403);
    assert.equal(nextCalled, false);
});

test('vendor middleware resolves a linked vendor while preserving its stable ID', async () => {
    authUserResponse = { data: { user: { id: 'student-auth-uid' } }, error: null };
    vendorResponse = {
        data: { ...approvedVendor, id: 'legacy-vendor-id', auth_user_id: 'student-auth-uid' },
        error: null,
    };
    const req = makeMiddlewareRequest();
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.vendor.id, 'legacy-vendor-id');
    assert.equal(req.user.id, 'student-auth-uid');
});

test('vendor middleware allows approved, unsuspended vendors', async () => {
    const req = makeMiddlewareRequest();
    const res = makeResponse();
    let nextCalled = false;
    await verifyVendor(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(req.vendor.id, 'vendor-1');
    assert.equal(req.user.id, 'vendor-1');
});

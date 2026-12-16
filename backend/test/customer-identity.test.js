'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { getApprovedCustomerIdentity } = require('../src/services/customer-identity');

function makeSupabase(responses) {
    const queried = [];
    return {
        queried,
        from(table) {
            queried.push(table);
            return {
                select() { return this; },
                eq() { return this; },
                maybeSingle: async () => responses[table] || { data: null, error: null },
            };
        },
    };
}

test('does not authorize an account without admin-controlled account_type', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: { status: 'approved' }, error: null },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-1',
        user_metadata: { account_type: 'student' },
        app_metadata: {},
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.deepEqual(supabase.queried, []);
});

test('student account checks only the student verification record', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: { status: 'approved' }, error: null },
        staff_verifications: { data: { status: 'approved' }, error: null },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-1',
        app_metadata: { account_type: 'student' },
    });
    assert.deepEqual(result, { ok: true, accountType: 'student' });
    assert.deepEqual(supabase.queried, ['student_verifications']);
});

test('staff account checks only the staff verification record', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: { status: 'approved' }, error: null },
        staff_verifications: { data: { status: 'approved' }, error: null },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-2',
        app_metadata: { account_type: 'staff' },
    });
    assert.deepEqual(result, { ok: true, accountType: 'staff' });
    assert.deepEqual(supabase.queried, ['staff_verifications']);
});

test('a student approval cannot authorize a staff account', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: { status: 'approved' }, error: null },
        staff_verifications: { data: { status: 'pending' }, error: null },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-2',
        app_metadata: { account_type: 'staff' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.deepEqual(supabase.queried, ['staff_verifications']);
});

test('a staff approval cannot authorize a student account', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: { status: 'rejected' }, error: null },
        staff_verifications: { data: { status: 'approved' }, error: null },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-1',
        app_metadata: { account_type: 'student' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 403);
    assert.deepEqual(supabase.queried, ['student_verifications']);
});

test('pending or rejected matching records cannot authorize checkout', async () => {
    for (const status of ['pending', 'rejected', null]) {
        const supabase = makeSupabase({
            student_verifications: { data: status ? { status } : null, error: null },
        });
        const result = await getApprovedCustomerIdentity(supabase, {
            id: 'customer-1',
            app_metadata: { account_type: 'student' },
        });
        assert.equal(result.ok, false);
        assert.equal(result.status, 403);
    }
});

test('missing verification schema fails closed with service unavailable', async () => {
    const supabase = makeSupabase({
        staff_verifications: { data: null, error: { code: '42P01' } },
    });
    const result = await getApprovedCustomerIdentity(supabase, {
        id: 'customer-2',
        app_metadata: { account_type: 'staff' },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
});

test('unexpected database errors are propagated', async () => {
    const supabase = makeSupabase({
        student_verifications: { data: null, error: { code: '42501', message: 'permission denied' } },
    });
    await assert.rejects(
        getApprovedCustomerIdentity(supabase, {
            id: 'customer-1',
            app_metadata: { account_type: 'student' },
        }),
        (error) => error?.code === '42501' && error?.message === 'permission denied',
    );
});

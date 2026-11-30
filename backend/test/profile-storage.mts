import assert from 'node:assert/strict';
import { readPersonalProfile, savePersonalProfile } from '../../frontend/src/lib/profileStorage.ts';

const values = new Map<string, string>([
  ['chandragiri_user_name', 'Legacy account'],
  ['chandragiri_account_number', '111111111'],
]);
const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
const profile = { fullName: ' Alice ', phoneNumber: '12345', bankName: 'Test Bank', accountNumber: '222222222', ifscCode: 'TEST0000001' };
assert.equal(readPersonalProfile('alice', storage).accountNumber, '');
savePersonalProfile('alice', profile, storage);
assert.equal(readPersonalProfile('alice', storage).fullName, 'Alice');
assert.equal(readPersonalProfile('alice', storage).accountNumber, '222222222');
assert.equal(readPersonalProfile('bob', storage).accountNumber, '');
savePersonalProfile('bob', { ...profile, fullName: 'Bob', accountNumber: '333333333' }, storage);
assert.equal(readPersonalProfile('alice', storage).accountNumber, '222222222');
assert.equal(readPersonalProfile('bob', storage).accountNumber, '333333333');
values.set('chandragiri_profile:bob', '{broken');
assert.equal(readPersonalProfile('bob', storage).fullName, '');
assert.throws(() => savePersonalProfile('', profile, storage), /Sign in/);
console.log('PASS: profile details stay separated by account, shared legacy data is ignored, and damaged data resets safely.');

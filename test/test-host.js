import { apply } from '../lib/index.js';

const listeners = new Map();
const settings = {
  get() {
    return { providers: {} };
  },
  async mutate() {
    throw new Error('empty provider configuration must not be mutated');
  },
};

const ctx = {
  get(name) {
    if (name === 'settings') return settings;
    return undefined;
  },
  on(event, handler) {
    listeners.set(event, handler);
  },
};

apply(ctx);

if (typeof listeners.get('settings/updated') !== 'function') {
  throw new Error('settings/updated listener was not registered');
}

console.log('baseurl-probe host apply test passed');

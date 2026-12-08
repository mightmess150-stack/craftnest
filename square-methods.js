export const SQUARE_METHOD_KINDS = ['google_pay', 'apple_pay', 'ach', 'cash_app', 'afterpay'];

const BUILD_TIMEOUT_MS = 20000;

const FAILED = {
  google_pay: 'We could not start Google Pay. Choose another way to pay.',
  apple_pay: 'We could not start Apple Pay. Choose another way to pay.',
  ach: 'Your bank transfer did not start. Try again or choose another way to pay.',
  cash_app: 'We could not start Cash App Pay. Choose another way to pay.',
  afterpay: 'We could not start Afterpay. Choose another way to pay.',
};

const FLAG_FOR_KIND = {
  google_pay: 'google_pay',
  apple_pay: 'apple_pay',
  ach: 'ach',
  cash_app: 'cash_app_pay',
  afterpay: 'afterpay',
};

const CONTAINER_FOR_KIND = { google_pay: 'google_pay', cash_app: 'cash_app', afterpay: 'afterpay' };

const SILENT_STATUSES = new Set(['cancel', 'abort', 'cancelled', 'canceled']);

function decimalString(amountMinor) {
  const minor = Math.round(Number(amountMinor));
  if (!Number.isFinite(minor) || minor <= 0) return '';
  const whole = Math.floor(minor / 100);
  const cents = String(minor % 100).padStart(2, '0');
  return `${whole}.${cents}`;
}

function withTimeout(promise, ms, onLate) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      reject(new Error('timeout'));
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) {
          if (onLate) onLate(value);
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function quiet(fn) {
  try {
    const out = fn();
    if (out && typeof out.catch === 'function') out.catch(() => {});
  } catch {
    // An SDK object that is already gone has nothing left to destroy.
  }
}

function emptyElement(element) {
  if (!element) return;
  while (element.firstChild) element.removeChild(element.firstChild);
}

export async function createSquareMethods({
  loadSquare,
  applicationId,
  locationId,
  flags,
  amountMinor,
  containers,
  redirectUrl,
  referenceId,
  onToken,
  onError,
  onBusy,
}) {
  const kinds = new Set();
  const objects = new Map();
  const listeners = [];
  const inFlight = new Map();
  const spaces = containers || {};
  const on = flags || {};
  let destroyed = false;
  let achSettled = false;

  const call = (fn, ...args) => {
    if (typeof fn !== 'function') return;
    try {
      fn(...args);
    } catch {
      // A page callback that throws must not break the other methods.
    }
  };
  const fail = (kind) => {
    if (!destroyed) call(onError, kind, FAILED[kind]);
  };
  const busy = (kind, value) => {
    if (!destroyed) call(onBusy, kind, value);
  };
  const deliver = (kind, token, verificationToken) => {
    if (destroyed) return;
    const payload = { kind, token };
    if (verificationToken) payload.verificationToken = verificationToken;
    call(onToken, payload);
  };

  function settle(kind, result) {
    if (destroyed) return false;
    const status = String((result && result.status) || '').toLowerCase();
    if (status === 'ok' && result.token) {
      deliver(kind, result.token, result.verificationToken);
      return true;
    }
    if (SILENT_STATUSES.has(status)) return false;
    fail(kind);
    return false;
  }

  function track(target, type, handler) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler);
    listeners.push({ target, type, handler });
  }

  function finishAch(result) {
    if (achSettled) return;
    achSettled = true;
    settle('ach', result);
  }

  async function runTokenize(kind, run) {
    if (destroyed) return undefined;
    if (inFlight.has(kind)) return inFlight.get(kind);
    busy(kind, true);
    const task = (async () => {
      try {
        return await run();
      } catch {
        fail(kind);
        return undefined;
      } finally {
        inFlight.delete(kind);
        busy(kind, false);
      }
    })();
    inFlight.set(kind, task);
    return task;
  }

  const amount = decimalString(amountMinor);
  const wanted = SQUARE_METHOD_KINDS.filter((kind) => {
    if (!on[FLAG_FOR_KIND[kind]]) return false;
    const slot = CONTAINER_FOR_KIND[kind];
    return !slot || Boolean(spaces[slot]);
  });

  let payments = null;
  if (wanted.length && amount && typeof loadSquare === 'function') {
    try {
      const square = await withTimeout(loadSquare(), BUILD_TIMEOUT_MS);
      payments = await square.payments(applicationId, locationId);
    } catch {
      payments = null;
    }
  }

  const request = (extra) => payments.paymentRequest({
    countryCode: 'US',
    currencyCode: 'USD',
    total: { amount, label: 'Total' },
    ...(extra || {}),
  });

  const builders = {
    async google_pay() {
      const sdk = await payments.googlePay(await request());
      return {
        sdk,
        async wire() {
          const container = spaces.google_pay;
          await sdk.attach(container);
          track(container, 'click', () => {
            runTokenize('google_pay', async () => settle('google_pay', await sdk.tokenize()));
          });
        },
      };
    },
    async apple_pay() {
      const sdk = await payments.applePay(await request());
      return { sdk, async wire() {} };
    },
    async ach() {
      const sdk = await payments.ach({ redirectURI: redirectUrl, transactionId: referenceId });
      return {
        sdk,
        async wire() {
          track(sdk, 'ontokenization', (event) => {
            const detail = (event && event.detail) || {};
            if (detail.error) finishAch({ status: 'Error' });
            else finishAch(detail.tokenResult || {});
          });
        },
      };
    },
    async cash_app() {
      const sdk = await payments.cashAppPay(await request({ pending: false }), {
        redirectURL: redirectUrl,
        referenceId,
      });
      return {
        sdk,
        async wire() {
          track(sdk, 'ontokenization', (event) => {
            const detail = (event && event.detail) || {};
            if (detail.error) {
              fail('cash_app');
              return;
            }
            settle('cash_app', detail.tokenResult || {});
          });
          await sdk.attach(spaces.cash_app);
        },
      };
    },
    async afterpay() {
      const sdk = await payments.afterpayClearpay(await request());
      return {
        sdk,
        async wire() {
          const container = spaces.afterpay;
          await sdk.attach(container);
          track(container, 'click', () => {
            runTokenize('afterpay', async () => settle('afterpay', await sdk.tokenize()));
          });
        },
      };
    },
  };

  if (payments) {
    await Promise.all(wanted.map(async (kind) => {
      let built = null;
      try {
        built = await withTimeout(builders[kind](), BUILD_TIMEOUT_MS, (late) => {
          if (late && late.sdk) quiet(() => late.sdk.destroy());
        });
        if (destroyed) {
          quiet(() => built.sdk.destroy());
          return;
        }
        objects.set(kind, built.sdk);
        await withTimeout(built.wire(), BUILD_TIMEOUT_MS);
        kinds.add(kind);
      } catch {
        objects.delete(kind);
        if (built && built.sdk) quiet(() => built.sdk.destroy());
        emptyElement(spaces[CONTAINER_FOR_KIND[kind]]);
        for (let i = listeners.length - 1; i >= 0; i -= 1) {
          const entry = listeners[i];
          const owned = entry.target === built?.sdk || entry.target === spaces[CONTAINER_FOR_KIND[kind]];
          if (owned) {
            quiet(() => entry.target.removeEventListener(entry.type, entry.handler));
            listeners.splice(i, 1);
          }
        }
      }
    }));
  }

  return {
    kinds,

    async tokenizeApplePay() {
      const sdk = objects.get('apple_pay');
      if (!sdk || !kinds.has('apple_pay')) {
        fail('apple_pay');
        return undefined;
      }
      return runTokenize('apple_pay', async () => settle('apple_pay', await sdk.tokenize()));
    },

    async tokenizeAch({ accountHolderName } = {}) {
      const sdk = objects.get('ach');
      if (!sdk || !kinds.has('ach')) {
        fail('ach');
        return undefined;
      }
      return runTokenize('ach', async () => {
        achSettled = false;
        const result = await sdk.tokenize({
          accountHolderName: String(accountHolderName || '').trim(),
          intent: 'CHARGE',
          amount,
          currency: 'USD',
        });
        if (result && typeof result === 'object' && 'status' in result) finishAch(result);
        return undefined;
      });
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const { target, type, handler } of listeners.splice(0)) {
        quiet(() => target.removeEventListener(type, handler));
      }
      for (const sdk of objects.values()) quiet(() => sdk.destroy());
      objects.clear();
      kinds.clear();
      for (const slot of Object.values(spaces)) emptyElement(slot);
    },
  };
}

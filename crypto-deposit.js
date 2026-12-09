/**
 * The crypto deposit panel.
 *
 * Pick a coin and network, get a permanent address, send whatever you like. The
 * address never changes and never expires, so this is not a checkout session
 * with a countdown. It is closer to a bank detail than to a payment page.
 *
 * Invoice pay uses `compact`: a PayNow-style currency dropdown (sorted so a
 * $6 invoice does not open on Bitcoin's $10 floor), QR beside the send
 * amount, and the address behind Get Address. History and the free-form
 * estimate stay on the full panel.
 */
import { h, Fragment } from '../vendor/preact.mjs';
import { useEffect, useMemo, useState } from '../vendor/hooks.mjs';

import { useDepositWatch } from '../lib/deposit-watch.js';
import { DepositStatus } from './deposit-status.js';
import htm from '../vendor/htm.mjs';
import { api, formatApiError } from '../api.js';
import { Icon } from '../lib/icons.js';
import { useT } from '../lib/i18n.js';
import { money } from '../lib/format.js';
import { Spinner } from './ui.js';
import {
  coinName, groupCryptoAssets, networkLabel, pickDefaultAsset,
  pickPreferredAsset, sortCryptoAssets,
} from '../lib/crypto-assets.js';

const html = htm.bind(h);

/**
 * A decorative QR-shaped pattern for the locked placeholder.
 *
 * Fixed rather than random so the panel does not shimmer on every render, and
 * it deliberately encodes nothing: at the point this is on screen no address
 * has been requested, so there is nothing it could encode. The three corner
 * blocks are what make it read as a QR at a glance.
 */
const PLACEHOLDER_QR_CELLS = (() => {
  const size = 21;
  const grid = [];
  for (let y = 0; y < size; y += 1) {
    const row = [];
    for (let x = 0; x < size; x += 1) {
      const corner = (cx, cy) => x >= cx && x < cx + 7 && y >= cy && y < cy + 7;
      const inFinder = corner(0, 0) || corner(size - 7, 0) || corner(0, size - 7);
      if (inFinder) {
        // Finder pattern: filled ring with a filled centre.
        const lx = x < 7 ? x : x - (size - 7);
        const ly = y < 7 ? y : y - (size - 7);
        const edge = lx === 0 || lx === 6 || ly === 0 || ly === 6;
        const middle = lx >= 2 && lx <= 4 && ly >= 2 && ly <= 4;
        row.push(edge || middle);
      } else {
        // A stable hash, so the pattern is the same every render.
        row.push(((x * 7 + y * 13 + x * y * 3) % 5) < 2);
      }
    }
    grid.push(row);
  }
  return grid;
})();

function sameAsset(a, b) {
  return a && b && a.network === b.network && a.asset === b.asset;
}

function formatSendAmount(quote, selected) {
  const raw = quote && quote.send_amount;
  if (raw == null || raw === '') return '';
  if (selected && selected.is_stablecoin) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n.toFixed(2);
  }
  return String(raw);
}

/**
 * A crypto amount at a length somebody can read.
 *
 * The API sends full precision, so an unformatted network fee arrives as
 * "0.001500028024728361 ETH". Every digit past the eighth is describing
 * fractions of a cent and all they do is make the row unreadable.
 */
function trimAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return String(value ?? '');
  const fixed = n.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
  // Below 1e-8 the whole figure would round away, so keep what we were given
  // rather than showing zero.
  return fixed === '0' ? String(value) : fixed;
}

/**
 * A USD figure that never claims a real cost is nothing.
 *
 * A Solana fee is a fraction of a cent, and `money()` rounds it to "$0.00".
 * Next to a non-zero crypto amount that reads as a bug rather than as "this
 * is negligible". "<$0.01" says the same thing and is true.
 */
function usdOrSubCent(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  if (n > 0 && n < 0.005) return '<$0.01';
  return money(n, 'USD');
}

/**
 * The figure alone, with no ticker on it.
 *
 * This is what the copy button puts on the clipboard and what the field
 * selects on focus, and it goes straight into a wallet's amount box. "0.00306
 * ETH" pasted there is not a number. The ticker is shown beside the field
 * instead, where it labels without being copied.
 */
function sendPreview(selected, usdAmount, quote) {
  if (quote && selected) return formatSendAmount(quote, selected);
  const due = Number(usdAmount);
  const rate = Number(selected?.applied_rate_usd || selected?.market_rate_usd);
  if (!selected || !(due > 0) || !(rate > 0)) return '';
  const raw = due / rate;
  return selected.is_stablecoin
    ? raw.toFixed(2)
    : raw.toPrecision(8).replace(/\.?0+$/, '');
}

export function CryptoDeposit({ compact = false, usdAmount, invoiceId }) {
  const t = useT('payment');
  const [assets, setAssets] = useState(null);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [address, setAddress] = useState(null);
  const [loadingAddress, setLoadingAddress] = useState(false);
  const [addressError, setAddressError] = useState(null);
  const [addressRetry, setAddressRetry] = useState(0);
  const [copied, setCopied] = useState(null);
  const [amount, setAmount] = useState(
    Number(usdAmount) > 0 ? String(usdAmount) : '',
  );
  const [quote, setQuote] = useState(null);
  const [deposits, setDeposits] = useState(null);
  const [plan, setPlan] = useState(null);
  // Which network the customer asked for an address on, rather than a bare
  // "they asked". A boolean cannot say *what* was asked for, so on switching
  // coin the reset and the fetch raced within one render: the reset cleared
  // the flag while the fetch, still holding the old value, started a request
  // for the new chain. That request was then abandoned by its own cleanup, so
  // its `finally` never ran and "Getting address…" stayed on a dead button.
  const [requestedNetwork, setRequestedNetwork] = useState(null);
  const showAddress = !!requestedNetwork && requestedNetwork === selected?.network;

  useEffect(() => {
    if (Number(usdAmount) > 0) setAmount(String(usdAmount));
  }, [usdAmount]);

  useEffect(() => {
    let alive = true;
    api.get('portal/crypto/assets')
      .then((d) => {
        if (!alive) return;
        const list = d?.assets || [];
        setAssets(list);
        if (list.length) setSelected(pickDefaultAsset(list));
      })
      .catch(() => alive && setError(t('wallet.unavailable')));
    return () => { alive = false; };
  }, []);

  // Polled in compact mode too. Compact is what invoice pay and the wallet
  // drawer use, and it previously skipped this entirely, so a payment that
  // had arrived was invisible on the two screens where somebody is waiting
  // for it.
  // Watching for the payment, rather than re-reading our own record and hoping.
  //
  // This used to poll `portal/crypto/deposits` on a timer, which only ever asked
  // what we had already written down. Nothing here could prompt the platform to
  // go and look, so a customer who had just sent a payment had no way to ask and
  // the only honest answer was "wait for the scan". The shared watcher asks the
  // chain, on the network being looked at, and does it for the wallet too so the
  // two behave the same.
  const watch = useDepositWatch({
    active: true,
    network: selected?.network,
  });
  const { confirming } = watch;

  useEffect(() => {
    if (watch.deposits) setDeposits(watch.deposits);
  }, [watch.deposits]);

  // Cheapest chain first, and a warning where the fee would eat the payment.
  useEffect(() => {
    if (!amount || Number(amount) <= 0) { setPlan(null); return undefined; }
    let alive = true;
    const qs = new URLSearchParams({ amount: String(amount) });
    if (invoiceId) qs.set('invoice_id', String(invoiceId));
    const timer = setTimeout(() => {
      api.get(`portal/crypto/plan?${qs}`)
        .then((d) => {
          if (!alive) return;
          setPlan(d);
          // Ethereum where this deployment offers it, the plan's cheapest
          // recommendation otherwise. Opening on the cheapest chain answers
          // "what should this cost" rather than "what will somebody
          // recognise", and the fee is still called out either way.
          setAssets((list) => {
            const match = pickPreferredAsset(list, d?.recommended);
            if (match) setSelected(match);
            return list;
          });
        })
        .catch(() => alive && setPlan(null));
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [amount, invoiceId]);

  // Switching coin or network puts the address away again, because the address
  // shown must never be one for a different chain than the label above it.
  //
  // `loadingAddress` has to come back too. The request for the old chain is
  // abandoned by its own cleanup, so its `finally` never runs, and leaving the
  // flag set left "Getting address…" on a disabled button for the new chain
  // with nothing on the way to clear it.
  useEffect(() => {
    setAddress(null);
    setAddressError(null);
    setLoadingAddress(false);
  }, [selected?.network, selected?.asset]);

  // Only fetched once the customer asks for it.
  //
  // This used to run on every coin change, so idly clicking through the list
  // claimed an address per network from the pool. Each one was permanently
  // assigned to that customer and added to the provider's watch list and to
  // every rotation the deposit scanner does. Browsing is not intent to pay,
  // and the pool is finite.
  //
  // Keyed on network rather than family: the QR URI is chain-specific, and a
  // missing chain_family on the asset row used to skip this request entirely,
  // which left invoice pay as a currency list with nothing under it.
  useEffect(() => {
    // Reads `requestedNetwork` rather than the derived flag, so a stale
    // closure cannot mistake "asked about Bitcoin" for "asked about this".
    if (!selected?.network || requestedNetwork !== selected.network) return undefined;
    if (address && address.network === selected.network) return undefined;
    let alive = true;
    setLoadingAddress(true);
    setAddressError(null);
    api.get(`portal/crypto/address?network=${encodeURIComponent(selected.network)}`)
      .then((d) => {
        if (!alive) return;
        setAddress(d);
      })
      .catch((e) => {
        if (!alive) return;
        setAddress(null);
        setAddressError(formatApiError(e) || t('wallet.addressUnavailable'));
      })
      .finally(() => alive && setLoadingAddress(false));
    return () => { alive = false; };
  }, [selected?.network, requestedNetwork, addressRetry]);

  const revealAddress = () => setRequestedNetwork(selected?.network || null);

  useEffect(() => {
    if (!selected || !amount || Number(amount) <= 0) { setQuote(null); return undefined; }
    let alive = true;
    const timer = setTimeout(() => {
      // invoice_id records the intent, which is what locks the rate and lets
      // the deposit settle the invoice rather than landing as a balance the
      // customer then has to spend by hand.
      const qs = new URLSearchParams({
        network: selected.network,
        asset: selected.asset,
        amount: String(amount),
      });
      if (invoiceId) qs.set('invoice_id', String(invoiceId));
      api.get(`portal/crypto/quote?${qs}`)
        .then((d) => alive && setQuote(d))
        .catch(() => alive && setQuote(null));
    }, 400);
    return () => { alive = false; clearTimeout(timer); };
  }, [selected?.network, selected?.asset, amount, invoiceId]);

  const copy = async (value, key) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      // Clipboard is unavailable over plain HTTP and in some embedded views.
    }
  };

  // API order, left alone. It is the same order every other surface uses.
  const sorted = useMemo(() => sortCryptoAssets(assets || []), [assets]);
  const coins = useMemo(() => groupCryptoAssets(sorted), [sorted]);
  const selectedCoin = coins.find((c) => c.asset === selected?.asset);

  function pickRow(value) {
    const [network, asset] = String(value || '').split('::');
    const row = sorted.find((a) => a.network === network && a.asset === asset);
    if (row) setSelected(row);
  }

  function assetKey(row) {
    return row ? `${row.network}::${row.asset}` : '';
  }

  const rateText = selected && Number(selected.market_rate_usd)
    ? `1 ${selected.asset} = ${money(Number(selected.market_rate_usd), 'USD')}`
    : '';

  if (error && !assets?.length) {
    return html`<p class="mcsh-quiet mcsh-sm">${error}</p>`;
  }
  if (assets === null) {
    // A line of grey text read as "nothing here" on a tab somebody had just
    // opened expecting a payment form.
    return html`
      <div class="mcsh-embed-pending" role="status" aria-live="polite">
        <${Spinner} size=${18} />
        <span>${t('wallet.loadingCrypto', {
          defaultValue: 'Loading payment options…',
        })}</span>
      </div>
    `;
  }
  if (!assets.length) {
    return html`<p class="mcsh-quiet mcsh-sm">${t('wallet.unavailable')}</p>`;
  }

  // A real QR, blurred, rather than an empty grey square.
  //
  // The placeholder has to look like the thing it stands for or the panel reads
  // as broken while it waits. So this renders a decorative pattern at the same
  // size and blurs it: the shape says "a QR code goes here", the blur says
  // "not yet". It is generated locally and encodes nothing. No address has
  // been requested at this point, and that is deliberate.
  const qrPlaceholder = html`
    <div class="mcsh-pn__qr mcsh-pn__qr--locked" aria-hidden="true">
      <div class="mcsh-pn__qr-blur">
        ${PLACEHOLDER_QR_CELLS.map((row, y) => html`
          <div class="mcsh-pn__qr-row" key=${y}>
            ${row.map((on, x) => html`
              <span key=${x} class=${on ? 'is-on' : ''}></span>
            `)}
          </div>
        `)}
      </div>
      <span class="mcsh-pn__qr-lock"><${Icon} name="lock" size=${16} /></span>
    </div>
  `;

  const qrBlock = showAddress && address && !loadingAddress
    ? html`
        <div
          class="mcsh-crypto__qrimg mcsh-pn__qr"
          dangerouslySetInnerHTML=${{ __html: address.qr_svg || '' }}
        ></div>
      `
    : showAddress && loadingAddress
      ? html`
          <div class="mcsh-pn__qr mcsh-pn__qr--locked" aria-busy="true">
            <${Spinner} />
          </div>
        `
      : qrPlaceholder;

  const alsoWorks = (address?.networks || [])
    .filter((n) => n !== selected?.network)
    .map((n) => sorted.find((a) => a.network === n)?.network_name || n);

  const picker = html`
    <div class="mcsh-crypto__picker">
      ${!compact && html`<p class="mcsh-wallet__label">${t('wallet.chooseAsset')}</p>`}
      <div class="mcsh-crypto__coins" role="listbox" aria-label=${t('wallet.chooseAsset')}>
        ${coins.map((coin) => html`
          <button
            type="button"
            key=${coin.asset}
            role="option"
            aria-selected=${selected?.asset === coin.asset ? 'true' : 'false'}
            class=${`mcsh-crypto__coin${selected?.asset === coin.asset ? ' is-active' : ''}`}
            onClick=${() => setSelected(coin.networks[0])}
          >${coin.display_name}</button>
        `)}
      </div>
      ${selectedCoin && selectedCoin.networks.length > 1 && html`
        <div class="mcsh-crypto__nets" role="group" aria-label=${t('wallet.network')}>
          ${selectedCoin.networks.map((row) => html`
            <button
              type="button"
              key=${row.network}
              class=${`mcsh-crypto__net${sameAsset(selected, row) ? ' is-active' : ''}`}
              onClick=${() => setSelected(row)}
            >${networkLabel(row)}</button>
          `)}
        </div>
      `}
    </div>
  `;

  const recv = selected && html`
    <div class="mcsh-crypto__detail">
      ${address?.requires_destination_tag && html`
        <div class="mcsh-crypto__warn is-critical">
          <${Icon} name="alert-triangle" size=${14} />
          <div>
            <strong>${t('wallet.destinationTagRequired')}</strong>
            <p>${t('wallet.destinationTagWarning')}</p>
          </div>
        </div>
      `}

      ${addressError && html`
        <div class="mcsh-crypto__warn is-critical">
          <${Icon} name="alert-triangle" size=${14} />
          <div>
            <p>${addressError}</p>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
              onClick=${() => setAddressRetry((n) => n + 1)}
            >${t('wallet.tryAgain')}</button>
          </div>
        </div>
      `}

      ${/* One frame for all three states. Rendering the waiting state as a
           single line of text used to collapse this block to nothing and then
           push it open again when the address landed, which is the jump the
           QR appeared to make. The QR slot is the same size throughout. */ ''}
      ${!(showAddress && address && !loadingAddress) && html`
        <div class="mcsh-crypto__recv mcsh-crypto__recv--stack">
          ${qrBlock}
          <div class="mcsh-crypto__recv-body">
            <p class="mcsh-wallet__label">${t('wallet.yourAddress')}</p>
            <p class="mcsh-quiet mcsh-sm">
              ${loadingAddress
                ? t('wallet.reservingAddress', {
                  defaultValue: 'Reserving an address on this network…',
                })
                : t('wallet.addressOnRequest', {
                  defaultValue: 'An address is reserved for you when you ask for it.',
                })}
            </p>
            <button
              type="button"
              class="mcsh-btn mcsh-btn-accent"
              disabled=${!selected || loadingAddress}
              onClick=${revealAddress}
            >${loadingAddress
              ? t('wallet.gettingAddress', { defaultValue: 'Getting address…' })
              : t('wallet.getAddress', { defaultValue: 'Get Address' })}</button>
          </div>
        </div>
      `}

      ${showAddress && address && !loadingAddress && html`
        <div class=${compact ? 'mcsh-crypto__recv' : 'mcsh-crypto__recv mcsh-crypto__recv--stack'}>
          <div
            class=${compact ? 'mcsh-crypto__qrimg mcsh-crypto__qrimg--sm' : 'mcsh-crypto__qrimg'}
            dangerouslySetInnerHTML=${{ __html: address.qr_svg || '' }}
          ></div>
          <div class="mcsh-crypto__recv-body">
            ${!compact && html`<p class="mcsh-wallet__label">${t('wallet.yourAddress')}</p>`}
            <div class="mcsh-crypto__addrrow">
              <code class="mcsh-crypto__addr">${address.address}</code>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                onClick=${() => copy(address.address, 'addr')}
              >
                ${copied === 'addr' ? t('wallet.copied') : t('wallet.copyAddress')}
              </button>
            </div>
            ${address.destination_tag != null && html`
              ${!compact && html`<p class="mcsh-wallet__label">${t('wallet.destinationTag')}</p>`}
              <div class="mcsh-crypto__addrrow">
                <code class="mcsh-crypto__addr">${address.destination_tag}</code>
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                  onClick=${() => copy(String(address.destination_tag), 'tag')}
                >
                  ${copied === 'tag' ? t('wallet.copied') : t('wallet.copyAddress')}
                </button>
              </div>
            `}
            ${address.x_address && html`
              ${!compact && html`<p class="mcsh-wallet__label">${t('wallet.useXAddress')}</p>`}
              <div class="mcsh-crypto__addrrow">
                <code class="mcsh-crypto__addr">${address.x_address}</code>
                <button
                  type="button"
                  class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                  onClick=${() => copy(address.x_address, 'x')}
                >
                  ${copied === 'x' ? t('wallet.copied') : t('wallet.copyAddress')}
                </button>
              </div>
            `}
            ${quote && html`
              <p class="mcsh-crypto__send">
                ${t('wallet.send')}
                ${' '}
                <strong>${formatSendAmount(quote, selected)} ${quote.asset}</strong>
                ${quote.below_minimum && html`
                  <span class="mcsh-crypto__belowmin">
                    ${' · '}
                    ${t('wallet.minimumIs', {
                      amount: money(Number(quote.minimum_usd), 'USD'),
                    })}
                  </span>
                `}
              </p>
            `}
            <p class="mcsh-crypto__hint">
              ${compact
                ? `${selected.network_name} · ${t('wallet.minimumIs', {
                    amount: money(Number(selected.min_deposit_usd), 'USD'),
                  })}`
                : html`
                    ${t('wallet.networkWarning', { network: selected.network_name })}
                    ${' · '}
                    ${t('wallet.minimumIs', {
                      amount: money(Number(selected.min_deposit_usd), 'USD'),
                    })}
                    ${' · '}
                    ${t('wallet.confirmationsNeeded', { count: selected.confirmations })}
                  `}
            </p>
            ${!compact && alsoWorks.length > 0 && html`
              <p class="mcsh-quiet mcsh-xs">
                ${t('wallet.evmCovers', { networks: alsoWorks.join(', ') })}
              </p>
            `}
          </div>
        </div>
      `}
    </div>
  `;

  const planFor = (asset) => (plan?.options || []).find(
    (o) => asset && o.network === asset.network && o.asset === asset.asset,
  );
  const selectedPlan = planFor(selected);

  // Shown whenever an address is on screen: that is the point at which a
  // customer is waiting, and the point at which silence reads as broken.
  const statusStrip = address ? html`
    <${DepositStatus} watch=${watch} compact=${compact} />
  ` : null;

  const pendingBanner = confirming.length > 0 ? html`
    <div class="mcsh-crypto__pending" role="status" aria-live="polite">
      <${Icon} name="clock" size=${14} />
      <div>
        <strong>
          ${confirming.length === 1
            ? t('wallet.paymentConfirming')
            : t('wallet.paymentsConfirming', { count: confirming.length })}
        </strong>
        ${confirming.map((d) => html`
          <p key=${d.id}>
            ${d.amount} ${d.asset} · ${d.network_name}
            ${' · '}
            ${d.status === 'held' && d.hold_reason
              ? d.hold_reason
              : `${d.confirmations}/${d.required_confirmations}`}
            <span class="mcsh-crypto__bar" aria-hidden="true">
              <span style=${`width:${d.confirmation_percent}%`}></span>
            </span>
          </p>
        `)}
      </div>
    </div>
  ` : null;

  if (compact) {
    const sendValue = sendPreview(selected, usdAmount, quote);
    return html`
      <div class="mcsh-crypto mcsh-crypto--compact mcsh-pn">
        ${statusStrip}
        ${pendingBanner}
        <div class="mcsh-pn__curhead">
          <span>${t('wallet.currency')}</span>
          ${rateText && html`<span class="mcsh-pn__rate">${rateText}</span>`}
        </div>
        <label class="mcsh-pn__select">
          <select
            class="mcsh-crypto__select"
            aria-label=${t('wallet.chooseAsset')}
            value=${assetKey(selected)}
            onChange=${(e) => pickRow(e.target.value)}
          >
            ${sorted.map((row) => html`
              <option
                key=${assetKey(row)}
                value=${assetKey(row)}
              >${row.display_name}</option>
            `)}
          </select>
          <${Icon} name="chevron-down" size=${16} />
        </label>

        ${address?.requires_destination_tag && html`
          <div class="mcsh-crypto__warn is-critical">
            <${Icon} name="alert-triangle" size=${14} />
            <div>
              <strong>${t('wallet.destinationTagRequired')}</strong>
              <p>${t('wallet.destinationTagWarning')}</p>
            </div>
          </div>
        `}

        ${addressError && html`
          <div class="mcsh-crypto__warn is-critical">
            <${Icon} name="alert-triangle" size=${14} />
            <div>
              <p>${addressError}</p>
              <button
                type="button"
                class="mcsh-btn mcsh-btn-ghost mcsh-btn--sm"
                onClick=${() => setAddressRetry((n) => n + 1)}
              >${t('wallet.tryAgain')}</button>
            </div>
          </div>
        `}

        <div class="mcsh-pn__recv">
          ${qrBlock}
          <div class="mcsh-pn__fields">
            ${sendValue && html`
              <label class="mcsh-pn__field">
                <span>${t('wallet.amount')}</span>
                <div class="mcsh-pn__box">
                  <input
                    readonly
                    value=${sendValue}
                    onFocus=${(e) => e.target.select()}
                  />
                  ${/* Beside the field, not inside it: the ticker belongs to
                       the label, and anything inside gets pasted. */ ''}
                  <span class="mcsh-pn__unit">${(quote && quote.asset) || selected?.asset}</span>
                  <button
                    type="button"
                    class="mcsh-pn__copy"
                    onClick=${() => copy(sendValue, 'amt')}
                    aria-label=${t('wallet.copyAddress')}
                  >
                    <${Icon} name=${copied === 'amt' ? 'check' : 'copy'} size=${14} />
                  </button>
                </div>
              </label>
            `}
            <span class="mcsh-pn__field-label">${t('wallet.yourAddress')}</span>
            ${address && showAddress
              ? html`
                  <div class="mcsh-pn__box">
                    <input
                      readonly
                      value=${address.address}
                      onFocus=${(e) => e.target.select()}
                    />
                    <button
                      type="button"
                      class="mcsh-pn__copy"
                      onClick=${() => copy(address.address, 'addr')}
                      aria-label=${t('wallet.copyAddress')}
                    >
                      <${Icon} name=${copied === 'addr' ? 'check' : 'copy'} size=${14} />
                    </button>
                  </div>
                  ${address.destination_tag != null && html`
                    <span class="mcsh-pn__field-label">${t('wallet.destinationTag')}</span>
                    <div class="mcsh-pn__box">
                      <input
                        readonly
                        value=${String(address.destination_tag)}
                        onFocus=${(e) => e.target.select()}
                      />
                      <button
                        type="button"
                        class="mcsh-pn__copy"
                        onClick=${() => copy(String(address.destination_tag), 'tag')}
                        aria-label=${t('wallet.copyAddress')}
                      >
                        <${Icon} name=${copied === 'tag' ? 'check' : 'copy'} size=${14} />
                      </button>
                    </div>
                  `}
                `
              : html`
                  <${Fragment}>
                    <button
                      type="button"
                      class="mcsh-pn-cta mcsh-pn-cta--sm"
                      disabled=${!selected || loadingAddress}
                      onClick=${revealAddress}
                    >${loadingAddress
                      ? t('wallet.gettingAddress', { defaultValue: 'Getting address…' })
                      : t('wallet.getAddress', { defaultValue: 'Get Address' })}</button>
                    <span class="mcsh-quiet mcsh-xs">
                      ${t('wallet.addressOnRequest', {
                        defaultValue: 'An address is reserved for you when you ask for it.',
                      })}
                    </span>
                  <//>
                `}
          </div>
        </div>
        ${selectedPlan && !selectedPlan.viable && html`
          <div class="mcsh-crypto__warn is-critical">
            <${Icon} name="alert-triangle" size=${14} />
            <div><p>${selectedPlan.note}</p></div>
          </div>
        `}
        ${selectedPlan && selectedPlan.viable && !selectedPlan.good_value && html`
          <div class="mcsh-crypto__warn">
            <${Icon} name="alert-triangle" size=${14} />
            <div><p>${selectedPlan.note}</p></div>
          </div>
        `}

        ${selected && html`
          <dl class="mcsh-pn__terms">
            <div>
              <dt>${t('wallet.confirmationsRequired', {
                defaultValue: 'Confirmations required',
              })}</dt>
              <dd>${selected.confirmations}</dd>
            </div>
            ${quote && html`
              <${Fragment}>
                <div>
                  <dt>${t('wallet.networkFee', { defaultValue: 'Network fee' })}</dt>
                  <dd>
                    ${trimAmount(quote.network_fee_amount)} ${quote.asset}
                    ${quote.network_fee_usd
                      ? html`<span class="mcsh-pn__terms-alt">
                          ${usdOrSubCent(quote.network_fee_usd)}
                        </span>`
                      : ''}
                  </dd>
                </div>
                <div class="is-total">
                  <dt>
                    ${invoiceId
                      ? t('wallet.appliedToInvoice', {
                        defaultValue: 'Applied to this invoice',
                      })
                      : t('wallet.creditedToBalance', {
                        defaultValue: 'Credited to your balance',
                      })}
                  </dt>
                  <dd>
                    ${money(
                      Number(quote.credited_estimate_usd ?? quote.usd_target), 'USD',
                    )}
                  </dd>
                </div>
              <//>
            `}
          </dl>
        `}
      </div>
    `;
  }

  return html`
    <${Fragment}>
      <div class="mcsh-crypto">
        <p class="mcsh-wallet__hint">${t('wallet.depositIntro')}</p>
        ${statusStrip}
        ${pendingBanner}
        ${picker}
        ${recv}

        <div class="mcsh-crypto__estimate">
          <p class="mcsh-wallet__label">${t('wallet.estimateTitle')}</p>
          <input
            max="100000"
            type="number"
            min="0"
            step="0.01"
            inputmode="decimal"
            class="mcsh-input"
            placeholder="100.00"
            value=${amount}
            onInput=${(e) => setAmount(e.target.value)}
          />
          ${quote && html`
            <dl class="mcsh-crypto__quote">
              <div>
                <dt>${t('wallet.send')}</dt>
                <dd><strong>${formatSendAmount(quote, selected)} ${quote.asset}</strong></dd>
              </div>
              <div>
                <dt>${t('wallet.marketRate')}</dt>
                <dd>${money(Number(quote.market_rate_usd), 'USD')}</dd>
              </div>
              <div>
                <dt>${t('wallet.spread')}</dt>
                <dd>${quote.spread_percent}%</dd>
              </div>
              <div>
                <dt>${t('wallet.networkFee')}</dt>
                <dd>${quote.network_fee_amount} ${quote.asset}</dd>
              </div>
              <div>
                <dt>${t('wallet.youGet')}</dt>
                <dd><strong>${money(Number(quote.usd_target), 'USD')}</strong></dd>
              </div>
            </dl>
          `}
        </div>

        ${deposits !== null && html`
          <div class="mcsh-crypto__history">
            <p class="mcsh-wallet__label">${t('wallet.recent')}</p>
            ${deposits.length === 0
              ? html`<p class="mcsh-quiet mcsh-xs">${t('wallet.noDeposits')}</p>`
              : deposits.slice(0, 8).map((d) => html`
                  <div class="mcsh-crypto__tx" key=${d.id}>
                    <span>
                      <strong>${d.amount} ${d.asset}</strong>
                      <span class="mcsh-quiet mcsh-xs">${d.network_name}</span>
                    </span>
                    <span class="mcsh-crypto__txstate">
                      ${d.status === 'credited'
                        ? html`<span class="mcsh-accent">
                            ${t('wallet.credited')}
                            ${d.credited_usd ? ` ${money(Number(d.credited_usd), 'USD')}` : ''}
                          </span>`
                        : d.status === 'held'
                          ? html`<span title=${d.hold_reason || ''}>${t('wallet.onHold')}</span>`
                          : html`<span>
                              ${t('wallet.confirming')}
                              ${` ${d.confirmations}/${d.required_confirmations}`}
                            </span>`}
                      ${d.explorer_url && html`
                        <a href=${d.explorer_url} target="_blank" rel="noopener noreferrer">
                          ${t('wallet.viewOnExplorer')}
                        </a>
                      `}
                    </span>
                  </div>
                `)}
          </div>
        `}
      </div>
    <//>
  `;
}

export default CryptoDeposit;

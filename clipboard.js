/**
 * Clipboard writes whose text is still being fetched when the click lands.
 *
 * Copy Logs reads the server's log file before it has anything to put on
 * the clipboard. Safari only honours a write made inside the click that asked
 * for it, and by the time a fetch resolves that click is over. Handing the
 * text over as a promise inside a `ClipboardItem` keeps the write inside the
 * gesture and lets the fetch run behind it. Browsers without that form get
 * the plain write once the text is here, which they allow.
 */

/**
 * @param {Promise<string>} pending the text, once known
 */
export async function writeClipboardText(pending) {
  const clip = navigator.clipboard;
  if (!clip) throw new Error('clipboard unavailable');
  if (typeof ClipboardItem !== 'undefined' && typeof clip.write === 'function') {
    const blob = pending.then((text) => new Blob([text], { type: 'text/plain' }));
    // The rejection is reported through `pending` below; this copy of it
    // must not surface as unhandled when the constructor refuses a promise.
    blob.catch(() => {});
    try {
      await clip.write([new ClipboardItem({ 'text/plain': blob })]);
      return;
    } catch {
      /* no promise support in this ClipboardItem, or write denied: try the plain form */
    }
  }
  await clip.writeText(await pending);
}

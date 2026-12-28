// Track composition on the actual input. Some IMEs send the final input before
// compositionend, others after it, and some omit the final input altogether.
export function bindSearchInput(input, search, { delay = 0, onCommit } = {}) {
  let composing = false;
  let disposed = false;
  let timer = null;
  let committed = input.value;
  let displayed = committed;

  function cancel() {
    clearTimeout(timer);
    timer = null;
  }

  function later(callback, ms) {
    cancel();
    const id = setTimeout(() => {
      if (timer !== id || disposed || composing || !input.isConnected) return;
      timer = null;
      callback();
    }, ms);
    timer = id;
  }

  function refresh() {
    if (committed === displayed) return;
    displayed = committed;
    search(committed);
  }

  function commit(afterComposition = false) {
    if (disposed || !input.isConnected) return;
    cancel();
    if (input.value !== committed) {
      committed = input.value;
      onCommit?.(committed);
    }
    if (committed === displayed) return;
    if (delay || afterComposition) later(refresh, delay);
    else refresh();
  }

  input.addEventListener('compositionstart', () => {
    composing = true;
    cancel();
  });
  input.addEventListener('compositionend', () => {
    composing = false;
    // Keep the whole value before a same-turn navigation. Only the repaint waits
    // for any trailing input, which can still supply a corrected final value.
    commit(true);
  });
  input.addEventListener('input', (event) => {
    if (composing || event.isComposing) {
      cancel();
      return;
    }
    commit();
  });

  return {
    get composing() { return composing; },
    get value() { return committed; },
    flush() {
      if (composing || timer == null) return;
      cancel();
      refresh();
    },
    reset() {
      cancel();
      composing = false;
      displayed = committed = input.value;
    },
    dispose() {
      cancel();
      disposed = true;
    },
  };
}

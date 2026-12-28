// Installed only in the static trial, after the reader's opening transition starts.
let trialTipOffered = false;
function offerTrialTip() {
  const key = "kaijuan-trial:pen-tip-v1";
  if (trialTipOffered) return;
  trialTipOffered = true;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {
    // With storage restricted the tip is still limited to once per visit.
  }
  const tip = document.getElementById("trialTip");
  const events = new AbortController();
  const appear = setTimeout(() => {
    if (document.getElementById("reader").hidden || document.querySelector("dialog[open]")) {
      dismiss();
      return;
    }
    tip.textContent = "点钢笔，划选一句写批注";
  }, 850);
  const expire = setTimeout(dismiss, 6500);
  function dismiss() {
    clearTimeout(appear);
    clearTimeout(expire);
    tip.textContent = "";
    events.abort();
  }
  for (const event of ["pointerdown", "keydown", "click"]) {
    document.addEventListener(event, dismiss, { capture: true, signal: events.signal });
  }
}

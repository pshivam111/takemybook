// Small helpers. The site also works without JavaScript, apart from live chat updates.
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-autosubmit]')) e.target.form.requestSubmit();
});

document.addEventListener('submit', (e) => {
  const form = e.target;
  if (form.dataset.confirm && !window.confirm(form.dataset.confirm)) return e.preventDefault();
  if ('once' in form.dataset) {
    const button = form.querySelector('button:not([type=button])');
    setTimeout(() => { button.disabled = true; });
  }
});
// Coming back with the browser's Back button must not leave a dead button behind.
window.addEventListener('pageshow', () => {
  document.querySelectorAll('[data-once] button').forEach((b) => { b.disabled = false; });
});

// Fields that only matter for some answers, such as the price of a book that isn't free.
for (const box of document.querySelectorAll('[data-show-when], [data-hide-when]')) {
  const [name, value] = (box.dataset.showWhen || box.dataset.hideWhen).split('=');
  const form = box.closest('form');
  const update = () => {
    const match = form.elements[name].value === value;
    box.hidden = box.dataset.showWhen ? !match : match;
    if (box.dataset.showWhen) box.querySelector('input').required = match;
  };
  form.addEventListener('change', update);
  window.addEventListener('pageshow', update);
  update();
}

for (const input of document.querySelectorAll('[data-preview]')) {
  const box = input.parentElement.querySelector('[data-preview-box]');
  input.addEventListener('change', () => {
    const max = Number(input.dataset.preview);
    input.setCustomValidity(input.files.length > max ? `Choose at most ${max} photos.` : '');
    input.reportValidity();
    for (const img of box.children) URL.revokeObjectURL(img.src);
    box.replaceChildren(...[...input.files].slice(0, max).map((file) => {
      const img = new Image();
      img.src = URL.createObjectURL(file);
      img.alt = '';
      return img;
    }));
  });
}

const list = document.querySelector('[data-chat]');
if (list) {
  const url = `/chats/${list.dataset.chat}/messages`;
  const headers = { accept: 'application/json' };
  const errorBox = document.querySelector('[data-send-error]');
  let last = Number(list.lastElementChild?.dataset.id || 0);
  let timer;
  let loading = null;
  const toEnd = () => { list.scrollTop = list.scrollHeight; };

  const add = (m) => {
    const li = document.createElement('li');
    li.className = `msg ${m.kind === 'status' ? 'status' : m.mine ? 'mine' : 'theirs'}`;
    li.dataset.id = m.id;
    const part = (tag, className, text) => {
      const el = document.createElement(tag);
      if (className) el.className = className;
      el.textContent = text;
      li.append(el);
    };
    if (m.offer) part('strong', 'offer', m.offer === 'Free' ? 'Can I have it free?' : `Offer: ${m.offer}`);
    if (m.body) part('span', 'pre', m.body);
    part('time', '', m.time);
    list.append(li);
  };

  const fetchNew = async () => {
    try {
      const res = await fetch(`${url}?after=${last}`, { headers });
      if (!res.ok) return;
      const { messages } = await res.json();
      const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      for (const m of messages) if (m.id > last) { add(m); last = m.id; }
      if (messages.length && (atEnd || messages.some((m) => m.mine))) toEnd();
    } catch { /* offline: the next round tries again */ }
  };
  // Only one request at a time, so a message can never be added twice.
  const refresh = () => {
    clearTimeout(timer);
    loading = (loading || Promise.resolve()).then(fetchNew).then(() => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(refresh, 3000);
    });
    return loading;
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

  for (const form of document.querySelectorAll('[data-send]')) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const button = form.querySelector('button');
      if (button.disabled) return;
      button.disabled = true;
      errorBox.hidden = true;
      try {
        const res = await fetch(url, { method: 'POST', headers, body: new URLSearchParams(new FormData(form)) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Not sent. Please try again.');
        form.reset();
        form.closest('details')?.removeAttribute('open');
        await refresh();
      } catch (err) {
        errorBox.textContent = err instanceof TypeError ? 'Not sent. Check your internet and try again.' : err.message;
        errorBox.hidden = false;
      }
      button.disabled = false;
    });
  }
  document.querySelector('[data-send] textarea')?.addEventListener('keydown', (e) => {
    // Enter sends on a computer. On phones it starts a new line.
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(hover: hover)').matches) {
      e.preventDefault();
      e.target.form.requestSubmit();
    }
  });
  toEnd();
  refresh();
}

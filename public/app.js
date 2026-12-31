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
  const [name, values] = (box.dataset.showWhen || box.dataset.hideWhen).split('=');
  const form = box.closest('form');
  const update = () => {
    const match = values.split('|').includes(form.elements[name].value);
    box.hidden = box.dataset.showWhen ? !match : match;
    if ('needed' in box.dataset) box.querySelector('input, select').required = match;
  };
  form.addEventListener('change', update);
  window.addEventListener('pageshow', update);
  update();
}

// Photos are collected from the camera and the gallery into one list, which the form then sends.
// Without JavaScript the plain file box stays and still works.
const photoInput = document.querySelector('[data-photos]');
if (photoInput) {
  const field = photoInput.closest('.field');
  const camera = field.querySelector('[data-camera]');
  const note = field.querySelector('[data-photo-note]');
  const thumbs = field.querySelector('[data-photo-list]');
  const maxMb = Number(photoInput.dataset.maxMb);
  let photos = [];

  const show = () => {
    const chosen = new DataTransfer();
    for (const file of photos) chosen.items.add(file);
    photoInput.files = chosen.files;
    for (const img of thumbs.querySelectorAll('img')) URL.revokeObjectURL(img.src);
    thumbs.replaceChildren(...photos.map((file, i) => {
      const box = document.createElement('div');
      const img = new Image();
      img.src = URL.createObjectURL(file);
      img.alt = `New photo ${i + 1}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link';
      remove.textContent = 'Remove';
      remove.setAttribute('aria-label', `Remove new photo ${i + 1}`);
      remove.addEventListener('click', () => {
        photos = photos.filter((other) => other !== file);
        note.hidden = true;
        show();
      });
      box.append(img, remove);
      return box;
    }));
  };

  const add = (files) => {
    const kept = document.querySelectorAll('[name=remove_photo]:not(:checked)').length;
    const room = Math.max(0, Number(photoInput.dataset.photos) - kept - photos.length);
    const small = files.filter((file) => file.size <= maxMb * 1024 * 1024);
    const problems = [];
    if (small.length < files.length) problems.push(`Photos larger than ${maxMb} MB were left out.`);
    if (small.length > room) problems.push(`A book can have ${photoInput.dataset.photos} photos, so the extra ones were left out.`);
    note.textContent = problems.join(' ');
    note.hidden = !problems.length;
    photos.push(...small.slice(0, room));
    show();
  };

  photoInput.addEventListener('change', () => add([...photoInput.files]));
  camera.addEventListener('change', () => {
    const files = [...camera.files];
    camera.value = ''; // so the camera can be used again
    add(files);
  });
  field.querySelector('[data-pick=camera]').addEventListener('click', () => camera.click());
  field.querySelector('[data-pick=files]').addEventListener('click', () => photoInput.click());
  photoInput.classList.add('hidden');
  photoInput.tabIndex = -1;
  field.querySelector('[data-photo-buttons]').hidden = false;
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
    if (m.swap) {
      part('strong', 'offer', m.swap.link ? '' : m.swap.title);
      if (m.swap.link) {
        const a = document.createElement('a');
        a.href = m.swap.link;
        a.textContent = m.swap.title;
        li.lastElementChild.append(a);
      }
      part('span', 'pre', `in exchange for ${m.swap.wanted}`);
    }
    if (m.body) part('span', 'pre', m.body);
    if (m.swap?.canAgree) {
      const form = document.createElement('form');
      form.method = 'post';
      form.action = `/chats/${list.dataset.chat}/swap`;
      const id = document.createElement('input');
      Object.assign(id, { type: 'hidden', name: 'message', value: m.id });
      const agree = document.createElement('button');
      Object.assign(agree, { className: 'button', name: 'action', value: 'agree', textContent: 'Agree to exchange' });
      form.append(id, agree);
      li.append(form);
    }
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
      // The book's state changed: show the new buttons, unless something is being typed.
      const typing = [...document.querySelectorAll('textarea, input:not([type=hidden])')].some((el) => el.value);
      if (messages.some((m) => m.kind === 'status') && !typing) window.location.reload();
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

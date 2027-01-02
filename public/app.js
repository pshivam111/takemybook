// Small helpers. The site also works without JavaScript, apart from live chat updates.
const texts = JSON.parse(document.body.dataset.texts);
const fill = (text, values) => text.replace(/\{(\w+)\}/g, (all, key) => values[key] ?? all);

// Dates and times in the visitor's own time zone.
const { lang, dataset } = document.documentElement;
// The visitor's own variety of the language, such as en-US, decides the order of day and month.
const intl = (lang !== 'ar' && navigator.languages.find((own) => own.split('-')[0] === lang)) || dataset.intl;
const clocks = {
  day: new Intl.DateTimeFormat(intl, { day: 'numeric', month: 'short', year: 'numeric' }),
  time: new Intl.DateTimeFormat(intl, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }),
  today: new Intl.DateTimeFormat(intl, { hour: 'numeric', minute: '2-digit' }),
};
const showTime = (el) => {
  const date = new Date(el.dateTime);
  const today = date.toDateString() === new Date().toDateString();
  el.textContent = clocks[el.dataset.when === 'time' && today ? 'today' : el.dataset.when].format(date);
};
document.querySelectorAll('time[data-when]').forEach(showTime);

// Counts this visit. See src/visits.js: nobody is followed from one day to the next.
const countVisit = () => navigator.sendBeacon?.('/visit', new URLSearchParams({ page: window.location.pathname }));
if (!navigator.webdriver) {
  if (document.prerendering) document.addEventListener('prerenderingchange', countVisit, { once: true });
  else countVisit();
}

// Graphs on the admin page: the number of the bar under the finger or mouse.
for (const chart of document.querySelectorAll('[data-chart]')) {
  const note = chart.querySelector('[data-chart-note]');
  const first = note.textContent;
  const plot = chart.querySelector('svg');
  const show = (e) => {
    const bar = e.target.closest('[data-say]');
    if (!bar) return;
    chart.querySelector('.on')?.classList.remove('on');
    bar.classList.add('on');
    note.textContent = bar.dataset.say;
  };
  plot.addEventListener('pointerover', show);
  plot.addEventListener('pointerdown', show);
  plot.addEventListener('pointerleave', (e) => {
    if (e.pointerType !== 'mouse') return;
    chart.querySelector('.on')?.classList.remove('on');
    note.textContent = first;
  });
}

// Phones can share to any app. Elsewhere the link opens WhatsApp.
if (navigator.share) {
  for (const link of document.querySelectorAll('[data-share]')) {
    link.textContent = texts.share;
    link.addEventListener('click', (e) => {
      e.preventDefault();
      navigator.share({ text: link.dataset.share }).catch(() => {}); // closed without sharing
    });
  }
}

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
      img.alt = fill(texts.newPhoto, { n: i + 1 });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'link';
      remove.textContent = texts.remove;
      remove.setAttribute('aria-label', fill(texts.removePhoto, { n: i + 1 }));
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
    if (small.length < files.length) problems.push(fill(texts.tooBig, { mb: maxMb }));
    if (small.length > room) problems.push(fill(texts.tooMany, { max: photoInput.dataset.photos }));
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
  const url = list.dataset.url || `/chats/${list.dataset.chat}/messages`;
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
    if (m.offer) part('strong', 'offer', m.offer);
    if (m.swap) {
      part('strong', 'offer', m.swap.link ? '' : m.swap.title);
      if (m.swap.link) {
        const a = document.createElement('a');
        a.href = m.swap.link;
        a.textContent = m.swap.title;
        li.lastElementChild.append(a);
      }
      part('span', 'pre', m.swap.note);
    }
    if (m.body) {
      part('span', 'pre', m.body);
      li.lastElementChild.dir = 'auto';
    }
    if (m.swap?.canAgree) {
      const form = document.createElement('form');
      form.method = 'post';
      form.action = `/chats/${list.dataset.chat}/swap`;
      const id = document.createElement('input');
      Object.assign(id, { type: 'hidden', name: 'message', value: m.id });
      const agree = document.createElement('button');
      Object.assign(agree, { className: 'button', name: 'action', value: 'agree', textContent: texts.agree });
      form.append(id, agree);
      li.append(form);
    }
    const time = document.createElement('time');
    time.dateTime = new Date(m.at).toISOString();
    time.dataset.when = 'time';
    showTime(time);
    li.append(time);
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
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || texts.notSent);
        form.reset();
        form.closest('details')?.removeAttribute('open');
        await refresh();
      } catch (err) {
        errorBox.textContent = err instanceof TypeError ? texts.offline : err.message;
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

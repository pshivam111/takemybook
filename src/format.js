const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export const formatDay = (ms) => day.format(ms);
export const formatTime = (ms) =>
  (day.format(ms) === day.format(Date.now()) ? time.format(ms) : `${day.format(ms)}, ${time.format(ms)}`);
export const rupees = (n) => (n === 0 ? 'Free' : `₹${n.toLocaleString('en-IN')}`);
export const coverClass = (id) => `cover-${id % 6}`;

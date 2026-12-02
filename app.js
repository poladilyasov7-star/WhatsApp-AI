const toast = document.getElementById('toast');
let toastTimer;
function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}
document.getElementById('dateLabel').textContent = new Intl.DateTimeFormat('az-AZ', {
  day: 'numeric', month: 'long', year: 'numeric'
}).format(new Date());

document.getElementById('connectBtn').addEventListener('click', () => {
  showToast('QR bağlantısı 2-ci mərhələdə backend-ə qoşulacaq.');
});
document.getElementById('aiToggle').addEventListener('change', (event) => {
  const enabled = event.target.checked;
  const state = document.getElementById('aiState');
  state.textContent = enabled ? 'AKTİV (DEMO)' : 'DEAKTİV';
  state.className = enabled ? 'tag' : 'tag warning';
  if (enabled) state.style.background = '#123b25', state.style.color = '#70e8a0';
  else state.removeAttribute('style');
  showToast(enabled ? 'Demo rejimində AI aktiv edildi.' : 'AI demo rejimində söndürüldü.');
});
document.getElementById('menuBtn').addEventListener('click', () => {
  document.getElementById('sidebar').classList.toggle('open');
});
document.querySelectorAll('.nav-link').forEach(link => {
  link.addEventListener('click', () => {
    document.querySelectorAll('.nav-link').forEach(item => item.classList.remove('active'));
    link.classList.add('active');
    document.getElementById('sidebar').classList.remove('open');
  });
});

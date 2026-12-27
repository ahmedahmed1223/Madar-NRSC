const choose = document.getElementById('choose');
const digest = document.getElementById('fingerprint');
const openButton = document.getElementById('open');
const statusLine = document.getElementById('status');
const filename = document.getElementById('name');
function refresh() {
  openButton.disabled = !filename.textContent || !/^[a-f0-9]{64}$/i.test(digest.value.trim());
}
choose.onclick = async () => {
  choose.disabled = true;
  try {
    const name = await window.madar.choose();
    if (!name) return;
    filename.textContent = name;
    digest.value = '';
    statusLine.textContent = '';
    digest.focus();
  } finally { choose.disabled = false; refresh(); }
};
digest.oninput = refresh;
document.querySelector('form').onsubmit = async event => {
  event.preventDefault();
  if (openButton.disabled) return;
  choose.disabled = digest.disabled = openButton.disabled = true;
  statusLine.textContent = 'جارٍ التحقق من الحزمة والقوالب…';
  try { statusLine.textContent = await window.madar.open(digest.value.trim().toLowerCase()); }
  catch { statusLine.textContent = 'تعذّر فتح البروفة على هذا الجهاز.'; }
  finally { choose.disabled = digest.disabled = false; refresh(); }
};

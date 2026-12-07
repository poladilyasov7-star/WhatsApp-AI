const $ = (id) => document.getElementById(id);
let adminPassword = sessionStorage.getItem('wa_admin_password') || '';
let pollTimer;
function toast(message){const el=$('toast');el.textContent=message;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2600)}
async function api(url, options={}) {
  const response=await fetch(url,{...options,headers:{'Content-Type':'application/json','x-admin-password':adminPassword,...(options.headers||{})}});
  const data=await response.json().catch(()=>({}));
  if(response.status===401) { sessionStorage.removeItem('wa_admin_password'); adminPassword=''; showLogin(); }
  if(!response.ok) throw new Error(data.error||`Server xətası: ${response.status}`);
  return data;
}
function showLogin(){ $('loginScreen').classList.remove('hidden'); $('app').classList.add('hidden'); clearInterval(pollTimer); }
function showApp(){ $('loginScreen').classList.add('hidden'); $('app').classList.remove('hidden'); $('date').textContent=new Intl.DateTimeFormat('az-AZ',{day:'numeric',month:'long',year:'numeric'}).format(new Date()); loadAll(); clearInterval(pollTimer); pollTimer=setInterval(loadAll,5000); }
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();$('loginError').textContent='';try{const p=$('password').value;const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:p})});const d=await r.json();if(!r.ok)throw new Error(d.error||'Giriş alınmadı');adminPassword=p;sessionStorage.setItem('wa_admin_password',p);showApp()}catch(err){$('loginError').textContent=err.message}});
$('logout').onclick=()=>{sessionStorage.removeItem('wa_admin_password');adminPassword='';showLogin()};
async function loadAll(){try{const [s,m,c]=await Promise.all([api('/api/status'),api('/api/messages'),api('/api/config')]);renderStatus(s);renderMessages(m.messages);if(!$('prompt').dataset.loaded){$('prompt').value=c.prompt;$('prompt').dataset.loaded='1'}}catch(e){$('overall').textContent='Server bağlantısı yoxdur';}}
function renderStatus(s){$('waStat').textContent=s.connection==='connected'?'Qoşulub':s.connection==='pairing'?'Kod gözlənilir':s.connection==='qr'?'QR gözlənilir':'Bağlı deyil';$('waTag').textContent=s.connection.toUpperCase();$('waTag').className='tag '+(s.connection==='connected'?'good':'');$('aiStat').textContent=s.aiEnabled?'Aktiv':'Deaktiv';$('aiTag').textContent=s.aiEnabled?'AKTİV':'DEAKTİV';$('aiTag').className='tag '+(s.aiEnabled?'good':'');$('aiToggle').checked=s.aiEnabled;$('voiceToggle').checked=!!s.voiceEnabled;$('voiceGender').value=s.voiceGender||'male';$('groqStat').textContent=s.hasGroqKey?'Hazır':'API açarı yoxdur';$('modelLabel').textContent=s.model;$('msgStat').textContent=document.querySelectorAll('.message').length;$('overall').textContent=s.connection==='connected'?'WhatsApp qoşulub':'Sistem işləyir';$('aiHint').textContent=s.lastError|| (s.hasGroqKey?'Groq API açarı tapıldı.':'Render-də GROQ_API_KEY əlavə et.');if($('imageHint')) $('imageHint').textContent=s.imageGenerationConfigured?'Pulsuz AI Horde aktivdir: 512×512, lazım olsa 448×448 ehtiyat rejimi (növbə ola bilər).':'Şəkil yaratmaq üçün əlavə API açarı lazım deyil.';if(s.lastError && s.connection!=='qr' && s.connection!=='connected') $('qrHelp').textContent='WhatsApp başladılmadı: '+s.lastError;loadQR(s)}
async function loadQR(s){if(s.connection==='pairing' && s.pairingCode){$('pairCodeBox').style.display='block';$('pairCodeBox').textContent=s.pairingCode;$('pairHelp').textContent='WhatsApp-da Qoşulmuş cihazlar → Cihaz qoş → Telefon nömrəsi ilə qoş bölməsinə kodu daxil et.';}if(s.connection!=='qr'){$('qrBox').innerHTML='<div class="qr-dummy">'+(s.connection==='connected'?'WhatsApp uğurla qoşulub ✓':'QR kod gözlənilir...')+'</div>';$('qrHelp').textContent=s.connection==='connected'?'Bağlantı aktivdir. Mesajlar avtomatik cavablandırıla bilər.':'Yeni QR kod server hazır olduqda görünəcək.';return}try{const d=await api('/api/qr');if(d.qr){$('qrBox').innerHTML=`<img alt="WhatsApp QR kodu" src="${d.qr}">`;$('qrHelp').textContent='QR kodu WhatsApp tətbiqində skan et.'}}catch(e){$('qrHelp').textContent=e.message}}
function renderMessages(items){if(!items.length){$('messageList').innerHTML='<p class="muted center">Hələ mesaj yoxdur.</p>';return}$('messageList').innerHTML=items.map(m=>`<div class="message"><span class="badge">${m.direction==='in'?'GƏLƏN':m.direction==='out'?'AI':'SİSTEM'}</span><div class="body"><b>${escapeHtml(m.sender||'Sistem')}</b><p>${escapeHtml(m.text)}</p><time>${new Date(m.time).toLocaleString('az-AZ')}</time></div></div>`).join('')}
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
$('aiToggle').addEventListener('change',async e=>{try{await api('/api/ai',{method:'POST',body:JSON.stringify({enabled:e.target.checked})});toast('AI ayarı yeniləndi');loadAll()}catch(err){e.target.checked=!e.target.checked;toast(err.message)}});
$('savePrompt').onclick=async()=>{try{await api('/api/prompt',{method:'POST',body:JSON.stringify({prompt:$('prompt').value})});toast('AI təlimatı yadda saxlandı')}catch(e){toast(e.message)}};
$('pairButton').onclick=async()=>{const phone=$('pairPhone').value.trim();if(!phone){toast('Telefon nömrəsini ölkə kodu ilə yaz');return;}const btn=$('pairButton');btn.disabled=true;btn.textContent='Kod hazırlanır...';$('pairHelp').textContent='Bağlantı hazırlanır, gözlə...';try{const d=await api('/api/pairing-code',{method:'POST',body:JSON.stringify({phone})});$('pairCodeBox').style.display='block';$('pairCodeBox').textContent=d.code;$('pairHelp').textContent=d.message;toast('Qoşulma kodu hazırdır');}catch(e){$('pairHelp').textContent=e.message;toast(e.message);}finally{btn.disabled=false;btn.textContent='Qoşulma kodu al';loadAll();}};
$('refresh').onclick=()=>loadAll();$('refreshMessages').onclick=()=>loadAll();
$('disconnect').onclick=async()=>{if(!confirm('WhatsApp bağlantısını kəsmək istəyirsən?'))return;try{await api('/api/logout',{method:'POST'});toast('Çıxış əmri göndərildi');loadAll()}catch(e){toast(e.message)}};
$('menu').onclick=()=>$('sidebar').classList.toggle('open');document.querySelectorAll('.nav').forEach(a=>a.onclick=()=>$('sidebar').classList.remove('open'));
if(adminPassword) api('/api/status').then(()=>showApp()).catch(()=>showLogin()); else showLogin();

$('voiceToggle').addEventListener('change',async e=>{
  try{
    await api('/api/voice',{method:'POST',body:JSON.stringify({enabled:e.target.checked,gender:$('voiceGender').value})});
    toast(e.target.checked?'Səsli cavab aktiv edildi':'Səsli cavab deaktiv edildi');
    loadAll();
  }catch(err){e.target.checked=!e.target.checked;toast(err.message)}
});
$('voiceGender').addEventListener('change',async e=>{
  try{
    await api('/api/voice',{method:'POST',body:JSON.stringify({enabled:$('voiceToggle').checked,gender:e.target.value})});
    toast('Səs seçimi yadda saxlandı');
  }catch(err){toast(err.message)}
});


(()=>{
// ── Constants ────────────────────────────────────────────────
const PLATFORMS={CLAUDE:"claude",CHATGPT:"chatgpt",GEMINI:"gemini",PERPLEXITY:"perplexity",UNKNOWN:"unknown"};
const PLATFORM_NAMES={claude:"Claude",chatgpt:"ChatGPT",gemini:"Gemini",perplexity:"Perplexity",unknown:"Unknown"};
const MSG={GET_TAB_STATE:"GET_TAB_STATE",DO_EXTRACT:"DO_EXTRACT",DO_EXPORT:"DO_EXPORT",GET_SETTINGS:"GET_SETTINGS"};
const STORE_KEYS={SETTINGS:"settings"};

// ── Storage helpers ──────────────────────────────────────────
const store={
  async get(k){return new Promise(r=>chrome.storage.local.get(k,d=>r(d[k]??null)));},
  async set(k,v){return new Promise((r,j)=>chrome.storage.local.set({[k]:v},()=>{if(chrome.runtime.lastError)return j(chrome.runtime.lastError);r();}));},
  async clear(){return new Promise(r=>chrome.storage.local.clear(r));}
};

function defaultSettings(){
  return{warningThreshold:75,exportFormat:"md",enabledPlatforms:["claude","chatgpt","gemini","perplexity"],updatedAt:0};
}

async function loadSettings(){
  const s=await store.get(STORE_KEYS.SETTINGS);
  return{...defaultSettings(),...(s??{})};
}

async function saveSettings(patch){
  const cur=await store.get(STORE_KEYS.SETTINGS)??defaultSettings();
  await store.set(STORE_KEYS.SETTINGS,{...cur,...patch,updatedAt:Date.now()});
  // notify service worker
  try{chrome.runtime.sendMessage({type:"SETTINGS_UPDATED"});}catch{}
}

// ── Utilities ────────────────────────────────────────────────
function fmt(n){return n>=1e6?`${(n/1e6).toFixed(1)}M`:n>=1e3?`${(n/1e3).toFixed(1)}K`:String(n);}
function $(id){return document.getElementById(id);}

// ── UI refs ──────────────────────────────────────────────────
const platName=$("platform-name"),
      tokenStats=$("token-stats"),
      progressBar=$("progress-bar"),
      tokenPct=$("token-pct"),
      msgCount=$("msg-count"),
      statusMsg=$("status-msg"),
      settingsToggle=$("btn-settings-toggle"),
      settingsPanel=$("settings-panel"),
      mainPanel=$("main-panel"),
      thresholdInput=$("threshold-input"),
      saveBtn=$("btn-save"),
      clearAllBtn=$("btn-clear-all"),
      settingsStatus=$("settings-status");

let settingsOpen=false;
let currentTabId=null;
let currentSettings=null;

// ── Init ─────────────────────────────────────────────────────
async function init(){
  currentSettings=await loadSettings();
  populateSettings(currentSettings);
  await refreshTokens();
  bindEvents();
}

// ── Token display ────────────────────────────────────────────
function displayUsage(platform, u){
  const names={claude:"Claude",chatgpt:"ChatGPT",gemini:"Gemini",perplexity:"Perplexity"};
  platName.textContent=names[platform]??platform??"Unknown";
  if(u&&u.limit>0){
    tokenStats.textContent=`${fmt(u.used)} / ${fmt(u.limit)}`;
    tokenPct.textContent=`${Math.round(u.percentage)}%`;
    msgCount.textContent=`${u.messagesCount} messages`;
    progressBar.style.width=`${Math.min(u.percentage,100)}%`;
    progressBar.classList.toggle("warn",u.percentage>=75&&u.percentage<90);
    progressBar.classList.toggle("danger",u.percentage>=90);
  }
}

async function refreshTokens(){
  try{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    if(!tab?.id)return;
    currentTabId=tab.id;

    // Show neutral loading state immediately
    platName.textContent="Detecting...";
    tokenStats.textContent="— / —";
    tokenPct.textContent="—";
    msgCount.textContent="— messages";
    progressBar.style.width="0%";
    progressBar.classList.remove("warn","danger");

    // Primary: GET_TAB_STATE reads from T which is populated by TOKEN_USAGE_UPDATED
    // TOKEN_USAGE_UPDATED fires from the WarningSystem MutationObserver — it uses
    // the real DOM token counter, so this is always accurate when available.
    const stateRes=await new Promise(r=>{
      chrome.runtime.sendMessage({type:"GET_TAB_STATE",payload:{tabId:tab.id}},r);
    });

    if(stateRes?.success&&stateRes.state?.tokenUsage){
      displayUsage(stateRes.state.platform, stateRes.state.tokenUsage);
      return;
    }

    // Fallback: T has no tokenUsage yet (page just loaded / service worker recycled).
    // Ask content script directly — it returns _warningSystem._lastUsage which is
    // the DOM-read value (same as TOKEN_USAGE_UPDATED).
    const extractResp=await new Promise(r=>{
      chrome.tabs.sendMessage(tab.id,{type:"DO_EXTRACT",payload:{}},(resp)=>{
        if(chrome.runtime.lastError){r(null);return;}
        r(resp);
      });
    });

    if(!extractResp?.success){
      platName.textContent="Not an AI page";
      return;
    }

    if(extractResp.tokenUsage&&extractResp.tokenUsage.limit>0){
      displayUsage(extractResp.platform, extractResp.tokenUsage);
      return;
    }

    // Last resort: WarningSystem hasn't run its first recount yet.
    // Show platform name and wait — TOKEN_USAGE_UPDATED will arrive shortly
    // and the user can reopen popup.
    const names={claude:"Claude",chatgpt:"ChatGPT",gemini:"Gemini",perplexity:"Perplexity"};
    platName.textContent=names[extractResp.platform]??extractResp.platform??"Unknown";
    tokenStats.textContent="Loading...";
    tokenPct.textContent="—";

  }catch(e){
    console.warn("[ZCS Popup] Token refresh failed:",e);
  }
}

// ── Settings ─────────────────────────────────────────────────
function populateSettings(s){
  thresholdInput.value=s.warningThreshold??75;
  document.querySelectorAll('input[name="export-fmt"]').forEach(r=>{
    r.checked=r.value===(s.exportFormat??"md");
  });
  document.querySelectorAll(".platform-chips input[type='checkbox']").forEach(cb=>{
    cb.checked=s.enabledPlatforms?.includes(cb.value)??true;
  });
}

async function onSave(){
  const threshold=parseInt(thresholdInput.value,10);
  if(isNaN(threshold)||threshold<50||threshold>100){
    showMsg(settingsStatus,"Threshold must be 50–100",true);return;
  }
  const exportFmt=document.querySelector('input[name="export-fmt"]:checked')?.value??"md";
  const platforms=[...document.querySelectorAll(".platform-chips input:checked")].map(c=>c.value);

  saveBtn.disabled=true;saveBtn.textContent="Saving…";
  try{
    await saveSettings({warningThreshold:threshold,exportFormat:exportFmt,enabledPlatforms:platforms});
    currentSettings={...currentSettings,warningThreshold:threshold,exportFormat:exportFmt,enabledPlatforms:platforms};
    showMsg(settingsStatus,"✓ Saved");
  }catch(e){
    showMsg(settingsStatus,"Error: "+e.message,true);
  }finally{
    saveBtn.disabled=false;saveBtn.textContent="Save Settings";
  }
}

async function onClearAll(){
  if(!confirm("Delete ALL ZCS data and reset to defaults?\n\nThis cannot be undone."))return;
  await store.clear();
  currentSettings=defaultSettings();
  populateSettings(currentSettings);
  showMsg(settingsStatus,"✓ All data cleared");
}

// ── Export ───────────────────────────────────────────────────
async function doExport(format){
  if(!currentTabId){showMsg(statusMsg,"No active AI tab",true);return;}
  chrome.tabs.sendMessage(currentTabId,{type:"DO_EXPORT",payload:{format}},r=>{
    if(chrome.runtime.lastError){showMsg(statusMsg,"Export failed",true);return;}
    if(r?.success===false){showMsg(statusMsg,r.error||"Export failed",true);return;}
    showMsg(statusMsg,`✓ Exported as .${format}`);
  });
}

// ── Toggle settings panel ────────────────────────────────────
function toggleSettings(){
  settingsOpen=!settingsOpen;
  settingsPanel.classList.toggle("hidden",!settingsOpen);
  settingsToggle.classList.toggle("active",settingsOpen);
  settingsToggle.title=settingsOpen?"Close settings":"Settings";
}

// ── Status helper ────────────────────────────────────────────
function showMsg(el,text,isError=false){
  el.textContent=text;
  el.classList.remove("hidden","error");
  if(isError)el.classList.add("error");
  clearTimeout(el._t);
  el._t=setTimeout(()=>el.classList.add("hidden"),3000);
}

// ── Events ───────────────────────────────────────────────────
function bindEvents(){
  settingsToggle.addEventListener("click",toggleSettings);
  saveBtn.addEventListener("click",onSave);
  clearAllBtn.addEventListener("click",onClearAll);
  $("btn-export-md").addEventListener("click",()=>doExport("md"));
  $("btn-export-json").addEventListener("click",()=>doExport("json"));
}

init().catch(console.error);
})();

var ZCS=(()=>{
/* ── CONSTANTS ── */
var PLATFORMS={CLAUDE:"claude",CHATGPT:"chatgpt",GEMINI:"gemini",PERPLEXITY:"perplexity",UNKNOWN:"unknown"};
var TOKEN_LIMITS={[PLATFORMS.CLAUDE]:200000,[PLATFORMS.CHATGPT]:128000,[PLATFORMS.GEMINI]:1000000,[PLATFORMS.PERPLEXITY]:128000,[PLATFORMS.UNKNOWN]:128000};
var PLATFORM_NAMES={[PLATFORMS.CLAUDE]:"Claude",[PLATFORMS.CHATGPT]:"ChatGPT",[PLATFORMS.GEMINI]:"Gemini",[PLATFORMS.PERPLEXITY]:"Perplexity",[PLATFORMS.UNKNOWN]:"Unknown Platform"};
var URL_PATTERNS={[PLATFORMS.CLAUDE]:/claude\.ai/,[PLATFORMS.CHATGPT]:/(chat\.openai\.com|chatgpt\.com)/,[PLATFORMS.GEMINI]:/gemini\.google\.com/,[PLATFORMS.PERPLEXITY]:/(\.|^)perplexity\.ai/};
var MSG={PLATFORM_DETECTED:"PLATFORM_DETECTED",TOKEN_USAGE_UPDATED:"TOKEN_USAGE_UPDATED",WARNING_DISMISSED:"WARNING_DISMISSED",GET_TAB_STATE:"GET_TAB_STATE",GET_TOKEN_USAGE:"GET_TOKEN_USAGE",SUMMARIZE_REQUEST:"SUMMARIZE_REQUEST",INJECT_REQUEST:"INJECT_REQUEST",DO_EXTRACT:"DO_EXTRACT",DO_INJECT:"DO_INJECT",SHOW_PREVIEW:"SHOW_PREVIEW",GET_SETTINGS:"GET_SETTINGS",SAVE_PREVIEW_DRAFT:"SAVE_PREVIEW_DRAFT",GET_PREVIEW_DRAFT:"GET_PREVIEW_DRAFT",CLEAR_PREVIEW_DRAFT:"CLEAR_PREVIEW_DRAFT",DO_EXPORT:"DO_EXPORT"};
var WARN_LEVELS={DEFAULT:75,CRITICAL:90,FULL:100};
var CHARS_PER_TOKEN=4,CJK_MULTIPLIER=1.5,MARKDOWN_MULTIPLIER=1.05,SYSTEM_RESERVE=2000;
var CONTEXT_RESTORED_HEADER=`[Context Restored — Session continued from previous conversation]\n\n`;
var INJECT_MAX_RETRIES=3,INJECT_RETRY_DELAY=1500;

/* ── PLATFORM DETECTION ── */
function detectPlatform(url){
  url=url||(window?.location?.href??'');
  for(let[id,pat] of Object.entries(URL_PATTERNS))if(pat.test(url))return{id,confidence:'high',method:'url'};
  return{id:PLATFORMS.UNKNOWN,confidence:'none',method:'none'};
}

/* ── READ REAL TOKEN LIMIT FROM PAGE (Claude shows it in the UI) ── */
function readPageTokenLimit(platformId){
  try{
    if(platformId===PLATFORMS.CLAUDE){
      // Claude shows "X / Y tokens (Z%)" in the composer footer
      // Selector targets the token counter text node
      let els=Array.from(document.querySelectorAll('*'));
      for(let el of els){
        if(el.children.length>0)continue; // only leaf text nodes
        let txt=el.textContent??'';
        // matches "210,000 / 375,000 tokens (56%)" or "2,100 / 200,000 tokens"
        let m=txt.match(/([\d,]+)\s*\/\s*([\d,]+)\s*tokens/i);
        if(m){
          let used=parseInt(m[1].replace(/,/g,''),10);
          let limit=parseInt(m[2].replace(/,/g,''),10);
          if(limit>0&&used>=0)return{used,limit};
        }
      }
    }
  }catch(e){}
  return null;
}

/* ── TOKEN ESTIMATOR ── */
var CJK_RE=/[\u3000-\u9fff\uac00-\ud7af\uf900-\ufaff]/g;
var ARABIC_RE=/[\u0600-\u06ff\u0750-\u077f]/g;
var DEVANAGARI_RE=/[\u0900-\u097f\u0980-\u09ff]/g;

class TokenCounter{
  constructor(platformId=PLATFORMS.UNKNOWN){
    this.platformId=platformId;
    this.limit=TOKEN_LIMITS[platformId]??TOKEN_LIMITS[PLATFORMS.UNKNOWN];
    this._counts=[];
  }
  loadMessages(msgs){this._counts=[];msgs.forEach(m=>this._addMsg(m));return this.getUsage();}
  _addMsg(msg){let t=TokenCounter.estimate(msg);this._counts.push({role:msg.role,tokens:t,index:msg.index});return t;}
  getUsage(){
    // Try to read the real numbers from the page first
    let pageData=readPageTokenLimit(this.platformId);
    if(pageData){
      let{used,limit}=pageData;
      let pct=Math.round(used/limit*100);
      return{platform:this.platformId,used,messageTokens:used,systemReserve:0,limit,remaining:Math.max(0,limit-used),percentage:pct,messagesCount:this._counts.length,perMessage:this._counts.map(c=>({...c})),source:'page'};
    }
    // Fallback: estimate from message content
    let msgTok=this._counts.reduce((s,c)=>s+c.tokens,0);
    let used=Math.min(msgTok+SYSTEM_RESERVE,this.limit);
    let pct=Math.round(used/this.limit*100);
    return{platform:this.platformId,used,messageTokens:msgTok,systemReserve:SYSTEM_RESERVE,limit:this.limit,remaining:Math.max(0,this.limit-used),percentage:pct,messagesCount:this._counts.length,perMessage:this._counts.map(c=>({...c})),source:'estimated'};
  }
  static estimate(msg){let{content='',hasCode=false}=msg;if(!content.trim())return 0;return hasCode?TokenCounter._estimateWithCode(content):TokenCounter.estimateText(content);}
  static estimateText(text=''){
    if(!text)return 0;
    let t=0;
    let cjk=(text.match(CJK_RE)||[]).length;
    let ar=(text.match(ARABIC_RE)||[]).length;
    let dv=(text.match(DEVANAGARI_RE)||[]).length;
    t+=Math.ceil((cjk+ar+dv)*CJK_MULTIPLIER);
    let latin=text.replace(CJK_RE,'').replace(ARABIC_RE,'').replace(DEVANAGARI_RE,'');
    t+=Math.ceil(latin.length/CHARS_PER_TOKEN);
    if(/[*_#`~>|\[\]()]/.test(latin))t=Math.ceil(t*MARKDOWN_MULTIPLIER);
    return t;
  }
  static _estimateWithCode(text){
    let segs=splitCodeBlocks(text),t=0;
    for(let{content,isCode} of segs)t+=isCode?Math.ceil(content.length/3):TokenCounter.estimateText(content);
    return t;
  }
}
function splitCodeBlocks(text){
  let segs=[],re=/```[\w]*\n[\s\S]*?```/g,last=0,m;
  while((m=re.exec(text))!==null){if(m.index>last)segs.push({content:text.slice(last,m.index),isCode:false});segs.push({content:m[0],isCode:true});last=re.lastIndex;}
  if(last<text.length)segs.push({content:text.slice(last),isCode:false});
  return segs;
}

/* ── TEXT EXTRACTION UTILITIES ── */
function extractNodeText(el){
  let c=el.cloneNode(true);
  // Remove any ZCS banners that may have been injected
  c.querySelectorAll('.zcs-root,.zcs-warning-banner,.zcs-preview-overlay').forEach(n=>n.remove());
  c.querySelectorAll('br').forEach(b=>b.replaceWith('\n'));
  ['p','div','li','h1','h2','h3','h4','h5','h6','blockquote'].forEach(tag=>c.querySelectorAll(tag).forEach(n=>{n.prepend('\n');n.append('\n');}));
  c.querySelectorAll('pre code, code').forEach(n=>{
    if(n.closest('pre')!==null){
      let lang=(Array.from(n.classList).find(cl=>cl.startsWith('language-'))||'').replace('language-','');
      n.prepend('\n```'+lang+'\n');n.append('\n```\n');
    } else {n.prepend('`');n.append('`');}
  });
  return(c.innerText??c.textContent??'').replace(/\r\n/g,'\n').replace(/\r/g,'\n').replace(/\n{3,}/g,'\n\n').replace(/[ \t]+$/gm,'').trim();
}

/* ── CLAUDE EXTRACTOR (fixed) ── */
// Claude DOM: each conversation turn is a sibling container.
// User turns:      [data-testid="user-message"]   (the message bubble itself)
// Assistant turns: [data-testid^="ai-turn"]  OR  div.contents inside a sibling after the user turn
// Strategy: select ALL turn containers in DOM order using a combined selector,
// then determine role per element. This is far more reliable than sibling-walking.
var SKIP_TESTIDS=new Set(["page-header","chat-input","chat-title-split","pin-sidebar-toggle","user-menu-button","model-selector-dropdown","wiggle-controls-actions","wiggle-controls-actions-toggle","action-bar-edit","action-bar-retry","action-bar-copy","voice-audio-to-visualizer","file-upload","file-thumbnail","chat-stale-nav-frame","chat-stale-nav-inert"]);

// Claude's conversation turn selectors — ordered from most specific to fallback
var CLAUDE_TURN_SELECTORS=[
  // Modern Claude: human-turn and ai-turn wrappers
  '[data-testid^="human-turn"], [data-testid^="ai-turn"]',
  // Fallback: user-message bubbles + direct assistant content containers
  '[data-testid="user-message"], [data-is-streaming], .whitespace-pre-wrap',
];

function claudeExtractMessages(){
  // Try each selector until we get results
  for(let sel of CLAUDE_TURN_SELECTORS){
    let els=Array.from(document.querySelectorAll(sel));
    if(els.length===0)continue;
    let msgs=[];
    for(let el of els){
      let tid=el.getAttribute('data-testid')||'';
      let role=tid==='user-message'||tid.startsWith('human-turn')?'user':
                tid.startsWith('ai-turn')?'assistant':
                el.hasAttribute('data-is-streaming')?'assistant':null;
      if(!role)continue;
      // Skip UI chrome elements
      if(isSkippableNode(el))continue;
      let text=extractNodeText(el);
      if(text.trim())msgs.push({role,content:text});
    }
    if(msgs.length>0)return msgs;
  }

  // Last resort: grab user messages and try to find assistant responses
  // by selecting .prose elements or .whitespace-pre-wrap that are NOT inside user turns
  let userEls=Array.from(document.querySelectorAll('[data-testid="user-message"]'));
  if(userEls.length===0)return [];

  // Collect all turn-like elements in DOM order with role heuristic
  let msgs=[];
  let allTurns=Array.from(document.querySelectorAll(
    '[data-testid="user-message"], .prose, .whitespace-pre-wrap, [data-message-author-role]'
  ));

  let seen=new Set();
  for(let el of allTurns){
    if(seen.has(el))continue;
    seen.add(el);
    // Skip if ancestor is already processed
    if(msgs.length>0&&el.closest('[data-testid="user-message"]')&&
       el.getAttribute('data-testid')!=='user-message')continue;
    if(isSkippableNode(el))continue;
    let tid=el.getAttribute('data-testid')||'';
    let role=tid==='user-message'?'user':
              el.getAttribute('data-message-author-role')==='user'?'user':
              el.getAttribute('data-message-author-role')==='assistant'?'assistant':null;
    if(!role)continue;
    let text=extractNodeText(el);
    if(text.trim())msgs.push({role,content:text});
  }
  return msgs;
}

function isSkippableNode(el){
  let tid=(el.getAttribute?.('data-testid')??'');
  if(SKIP_TESTIDS.has(tid))return true;
  let childTids=Array.from(el.querySelectorAll('[data-testid]')).map(e=>e.getAttribute('data-testid'));
  return childTids.length>0&&childTids.every(t=>SKIP_TESTIDS.has(t));
}

/* ── PLATFORM CONFIGS ── */
var CLAUDE_CONFIG={
  id:'claude',
  // Combined selector that picks up BOTH human and AI turns
  turnSelector:'[data-testid^="human-turn"], [data-testid^="ai-turn"], [data-testid="user-message"]',
  userTurnSelector:'[data-testid^="human-turn"], [data-testid="user-message"]',
  assistantTurnSelector:'[data-testid^="ai-turn"]',
  messageBodySelector:'.contents, .whitespace-pre-wrap',
  codeBlockSelector:'pre code, code',
  inputSelector:'[contenteditable="true"][data-placeholder]',
  getRoleFromElement(el){
    let tid=el.getAttribute('data-testid')||'';
    return tid==='user-message'||tid.startsWith('human-turn')?'user':'assistant';
  },
  extractMessages:claudeExtractMessages,
  hasLazyLoading:false,
  scrollContainerSelector:null
};

var CHATGPT_CONFIG={
  id:'chatgpt',turnSelector:'article[data-message-author-role]',
  userTurnSelector:'article[data-message-author-role="user"]',
  assistantTurnSelector:'article[data-message-author-role="assistant"]',
  messageBodySelector:'.markdown, .whitespace-pre-wrap',codeBlockSelector:'pre code, code',
  inputSelector:'#prompt-textarea',
  getRoleFromElement(el){return el.getAttribute('data-message-author-role')==='user'?'user':'assistant';},
  hasLazyLoading:true,scrollContainerSelector:'[class*="conversation"]'
};
var GEMINI_CONFIG={
  id:'gemini',turnSelector:'user-query, model-response',
  userTurnSelector:'user-query',assistantTurnSelector:'model-response',
  messageBodySelector:'.query-text, .response-content, .markdown',codeBlockSelector:'pre code, code',
  inputSelector:'.ql-editor[contenteditable="true"], [contenteditable="true"]',
  getRoleFromElement(el){let t=el.tagName?.toLowerCase();return t==='user-query'?'user':t==='model-response'?'assistant':el.querySelector('user-query')?'user':'assistant';},
  hasLazyLoading:false,scrollContainerSelector:null
};
var PERPLEXITY_CONFIG={
  id:'perplexity',turnSelector:'[data-testid="user-query-bubble"], [data-testid="answer"]',
  userTurnSelector:'[data-testid="user-query-bubble"]',assistantTurnSelector:'[data-testid="answer"]',
  messageBodySelector:'.prose, .whitespace-pre-line',codeBlockSelector:'pre code, code',
  inputSelector:'textarea[placeholder]',
  getRoleFromElement(el){return(el.getAttribute('data-testid')||'')==='user-query-bubble'?'user':'assistant';},
  hasLazyLoading:false,scrollContainerSelector:null
};
var PLATFORM_CONFIGS={claude:CLAUDE_CONFIG,chatgpt:CHATGPT_CONFIG,gemini:GEMINI_CONFIG,perplexity:PERPLEXITY_CONFIG};
function getPlatformConfig(id){return PLATFORM_CONFIGS[id]??null;}

/* ── EXTRACTOR ── */
var SCROLL_TIMEOUT=8000,SCROLL_WAIT=600;
class Extractor{
  constructor(platformId){this.platformId=platformId;this.config=getPlatformConfig(platformId);}
  async extract(){
    if(!this.config)return this._empty('unsupported platform');
    if(typeof this.config.extractMessages==='function'){
      let msgs=this.config.extractMessages();
      if(msgs&&msgs.length){
        let enriched=msgs.map((m,i)=>({role:m.role,content:m.content,index:i,timestamp:null,hasCode:(m.content.includes('```')||m.content.includes('`'))})).filter(m=>m.content.trim().length>0);
        let totalChars=enriched.reduce((s,m)=>s+m.content.length,0);
        return{platform:this.platformId,messages:enriched,totalChars,extractedAt:Date.now(),
               meta:{messageCount:enriched.length,userCount:enriched.filter(m=>m.role==='user').length,
                     assistantCount:enriched.filter(m=>m.role==='assistant').length,wasScrolled:false,isPartial:false,warning:null}};
      }
    }
    let scrolled=this.config.hasLazyLoading?await this._scrollToLoad():false;
    let msgs=this._queryTurns().map((el,i)=>this._extractMsg(el,i)).filter(m=>m.content.trim().length>0);
    return{platform:this.platformId,messages:msgs,totalChars:msgs.reduce((s,m)=>s+m.content.length,0),
           extractedAt:Date.now(),meta:{messageCount:msgs.length,userCount:msgs.filter(m=>m.role==='user').length,
           assistantCount:msgs.filter(m=>m.role==='assistant').length,wasScrolled:scrolled,isPartial:false,warning:null}};
  }
  _queryTurns(){let els=Array.from(document.querySelectorAll(this.config.turnSelector));if(!els.length)console.warn('[ZCS Extractor] No turns:',this.config.turnSelector);return els;}
  _extractMsg(el,i){
    let role=this.config.getRoleFromElement(el);
    let body=el.querySelector(this.config.messageBodySelector)??el;
    let text=extractNodeText(body);
    let tsEl=el.querySelector('time[datetime]');
    let ts=tsEl?Date.parse(tsEl.getAttribute('datetime')):null;
    return{role,content:text,index:i,timestamp:isNaN(ts)?null:ts,hasCode:!!el.querySelector(this.config.codeBlockSelector)};
  }
  async _scrollToLoad(){
    let sel=this.config.scrollContainerSelector;
    let container=sel?document.querySelector(sel):document.scrollingElement??document.documentElement;
    if(!container)return false;
    let initial=document.querySelectorAll(this.config.turnSelector).length;
    let deadline=Date.now()+SCROLL_TIMEOUT,prev=-1;
    while(Date.now()<deadline){container.scrollTop=0;await sleep(SCROLL_WAIT);let n=document.querySelectorAll(this.config.turnSelector).length;if(n===prev)break;prev=n;}
    container.scrollTop=container.scrollHeight;
    return document.querySelectorAll(this.config.turnSelector).length!==initial;
  }
  _empty(warn){return{platform:this.platformId??PLATFORMS.UNKNOWN,messages:[],totalChars:0,extractedAt:Date.now(),meta:{messageCount:0,userCount:0,assistantCount:0,wasScrolled:false,isPartial:true,warning:warn}};}
}
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}

/* ── EXPORTER ── */
function exportConversation(format='md'){
  try{
    let config=getPlatformConfig(currentPlatformId);
    let msgs=[];

    // Use extractMessages if available (Claude custom extractor)
    if(config&&typeof config.extractMessages==='function'){
      msgs=config.extractMessages();
    } else if(config){
      // Generic: query turns from DOM
      let els=Array.from(document.querySelectorAll(config.turnSelector));
      for(let i=0;i<els.length;i++){
        let el=els[i];
        let role=config.getRoleFromElement(el);
        let text=extractNodeText(el);
        if(text.trim())msgs.push({role,content:text});
      }
    }

    // Remove any ZCS-injected content from exported messages
    msgs=msgs.map(m=>({...m,content:m.content.replace(/\[Context Restored[^\]]*\][^\n]*/g,'').trim()})).filter(m=>m.content.length>0);

    if(format==='json'){
      let data={exportedAt:new Date().toISOString(),platform:PLATFORM_NAMES[currentPlatformId]??currentPlatformId,messageCount:msgs.length,messages:msgs.map(m=>({role:m.role,content:m.content}))};
      downloadFile(JSON.stringify(data,null,2),'application/json','zcs-export.json');
    } else {
      let platName=PLATFORM_NAMES[currentPlatformId]??currentPlatformId;
      let md=`# Conversation Export\n_Platform: ${platName} · Exported: ${new Date().toLocaleString()} · ${msgs.length} messages_\n\n---\n\n`;
      for(let msg of msgs){
        let label=msg.role==='user'?'**You:**':'**AI:**';
        md+=`${label}\n\n${msg.content}\n\n---\n\n`;
      }
      downloadFile(md,'text/markdown','zcs-export.md');
    }
    return{success:true,messageCount:msgs.length};
  }catch(err){
    console.error('[ZCS Export] Failed:',err);
    return{success:false,error:err.message};
  }
}
function downloadFile(content,mimeType,filename){
  let blob=new Blob([content],{type:mimeType});
  let url=URL.createObjectURL(blob);
  let a=document.createElement('a');
  a.href=url;a.download=filename;document.body.appendChild(a);a.click();
  setTimeout(()=>{URL.revokeObjectURL(url);a.remove();},1000);
}

function triggerExport(format){exportConversation(format);}

/* ── WARNING BANNER ── */
var BANNER_ID='zcs-warning-banner',PROGRESS_ID='zcs-warning-progress',LABEL_ID='zcs-warning-label',MSG_ID='zcs-warning-msg',DEBOUNCE_MS=800,DISMISSED_KEY='zcs_warning_dismissed_pct';
var _cachedSettings=null;
function updateCachedSettings(s){_cachedSettings=s;}

class WarningSystem{
  constructor(platformId,config){
    this.platformId=platformId;this.config=config;
    this.counter=new TokenCounter(platformId);
    this._observer=null;this._debTimer=null;this._level=null;this._dismissed=false;this._lastUsage=null;
  }
  start(){
    this._restoreDismissed();
    let root=this._findRoot();
    if(!root){console.warn('[ZCS Warning] No root found, retrying in 3s');setTimeout(()=>this.start(),3e3);return;}
    this._observer=new MutationObserver(()=>this._scheduleRecount());
    this._observer.observe(root,{childList:true,subtree:true});
    this._recount();
    console.log('[ZCS Warning] Observer attached on',this.platformId);
  }
  stop(){this._observer?.disconnect();this._observer=null;clearTimeout(this._debTimer);this._removeBanner();}
  _findRoot(){return document.querySelector('main')??document.body;}
  _scheduleRecount(){clearTimeout(this._debTimer);this._debTimer=setTimeout(()=>this._recount(),DEBOUNCE_MS);}
  async _recount(){
    try{
      let msgs=await requestExtraction();
      // Always compute usage (will prefer page token data when available)
      if(msgs)this.counter.loadMessages(msgs);
      let usage=this.counter.getUsage();
      this._lastUsage=usage;
      chrome.runtime.sendMessage({type:MSG.TOKEN_USAGE_UPDATED,payload:usage}).catch(()=>{});
      this._evaluateAndRender(usage);
    }catch(e){console.warn('[ZCS Warning] Recount error:',e.message);}
  }
  _evaluateAndRender(usage){
    let pct=usage.percentage;
    let thresh=_cachedSettings?.warningThreshold??WARN_LEVELS.DEFAULT;
    let level=null;
    if(pct>=WARN_LEVELS.FULL)level='full';
    else if(pct>=WARN_LEVELS.CRITICAL)level='critical';
    else if(pct>=thresh)level='warn';
    if(this._dismissed&&level==='warn'){this._removeBanner();return;}
    if(level===null){if(this._level!==null){this._removeBanner();this._removeFullCard();}this._level=null;return;}
    if(level!==this._level||!document.getElementById(BANNER_ID)){
      this._level=level;
      if(level==='full'){this._removeBanner();this._renderFullCard(usage);}
      else{this._removeFullCard();this._renderBanner(usage,level);}
    } else {this._updateProgress(usage);}
  }
  _renderBanner(usage,level){
    this._removeBanner();
    let div=document.createElement('div');
    div.id=BANNER_ID;div.className=`zcs-root zcs-warning-banner zcs-warning--${level}`;
    div.setAttribute('role','alert');div.setAttribute('aria-live','assertive');
    div.innerHTML=buildBannerHTML(usage,level);
    document.body.prepend(div);
    div.querySelector('.zcs-btn-dismiss')?.addEventListener('click',()=>this._dismiss());
  }
  _renderFullCard(usage){
    this._removeFullCard();
    let card=document.createElement('div');
    card.id='zcs-full-card';card.className='zcs-root';
    card.setAttribute('role','alertdialog');card.setAttribute('aria-live','assertive');
    let pct=Math.round(usage.percentage);
    let used=fmtT(usage.used),limit=fmtT(usage.limit);
    card.innerHTML=`<div class="zcs-full-card-header"><span class="zcs-full-card-icon">⛔</span><span class="zcs-full-card-title">Context Limit Reached</span></div><div class="zcs-full-card-body">${used} / ${limit} tokens used. Export this conversation before starting a new session.</div><div class="zcs-full-card-bar-wrap"><div class="zcs-full-card-track"><div class="zcs-full-card-fill" style="width:100%"></div></div><span class="zcs-full-card-pct">${pct}%</span></div><div class="zcs-full-card-actions"><button class="zcs-btn-export-md">↓ Export .md</button><button class="zcs-btn-export-json">↓ Export .json</button></div>`;
    document.body.appendChild(card);
    card.querySelector('.zcs-btn-export-md')?.addEventListener('click',()=>triggerExport('md'));
    card.querySelector('.zcs-btn-export-json')?.addEventListener('click',()=>triggerExport('json'));
  }
  _removeFullCard(){document.getElementById('zcs-full-card')?.remove();}
  
  _updateProgress(usage){
    let bar=document.getElementById(PROGRESS_ID),lbl=document.getElementById(LABEL_ID),msg=document.getElementById(MSG_ID);
    if(bar)bar.style.width=`${usage.percentage}%`;
    if(lbl)lbl.textContent=`${usage.percentage}%`;
    if(msg)msg.textContent=buildSubtext(usage,this._level);
  }
  _removeBanner(){document.getElementById(BANNER_ID)?.remove();}
  _dismiss(){
    this._dismissed=true;this._persistDismissed();this._removeBanner();this._level=null;
    chrome.runtime.sendMessage({type:MSG.WARNING_DISMISSED,payload:{percentage:this._lastUsage?.percentage??0}}).catch(()=>{});
  }
  _emitSummarize(trigger){window.dispatchEvent(new CustomEvent('zcs:summarize-requested',{detail:{trigger,platform:this.platformId}}));}

  _persistDismissed(){try{chrome.storage.session.set({[DISMISSED_KEY]:this._lastUsage?.percentage??0});}catch{}}
  _restoreDismissed(){try{chrome.storage.session.get(DISMISSED_KEY,r=>{let v=r?.[DISMISSED_KEY];if(v!==undefined&&v<WARN_LEVELS.CRITICAL)this._dismissed=true;});}catch{}}
}

function buildBannerHTML(usage,level){
  let icon=level==='critical'?'🔴':'⚠️';
  let title=level==='critical'?'Critical — Context Almost Full':'Warning — Context Window Filling Up';
  let dismiss=level==='warn'?'<button class="zcs-btn zcs-btn-dismiss" aria-label="Dismiss warning">Dismiss</button>':'';
  return`<div class="zcs-warning-inner"><div class="zcs-warning-left"><span class="zcs-warning-icon" aria-hidden="true">${icon}</span><div class="zcs-warning-text"><span class="zcs-warning-title">${title}</span><span class="zcs-warning-subtext" id="${MSG_ID}">${buildSubtext(usage,level)}</span></div></div><div class="zcs-warning-center"><div class="zcs-progress-track" role="progressbar" aria-valuenow="${usage.percentage}" aria-valuemin="0" aria-valuemax="100" aria-label="Context window usage"><div class="zcs-progress-fill" id="${PROGRESS_ID}" style="width:${usage.percentage}%"></div></div><span class="zcs-warning-pct" id="${LABEL_ID}">${usage.percentage}%</span></div><div class="zcs-warning-right">${dismiss}</div></div>`;
}
function buildSubtext(u,level){
  let used=fmtT(u.used),limit=fmtT(u.limit),rem=fmtT(u.remaining);
  if(level==='critical')return`${used} / ${limit} tokens used — only ~${rem} remaining. Export soon.`;
  return`${used} / ${limit} tokens used — ${rem} remaining.`;
}
function fmtT(n){return n>=1e6?`${(n/1e6).toFixed(1)}M`:n>=1e3?`${(n/1e3).toFixed(1)}K`:String(n);}

/* ── PREVIEW PANEL ── */
class PreviewPanel{
  constructor(){
    this._result=null;this._editing=false;this._text='';this._dirty=false;
    this._regenerating=false;this._injecting=false;
    this._onPreviewEvent=this._onPreviewEvent.bind(this);
    this._onInjectResponse=()=>{}; // FIX: was null — caused "Cannot read properties of undefined (reading 'bind')"
    this._onKeyDown=this._onKeyDown.bind(this);
    this._debouncedSave=debounce((id,text)=>this._saveDraft(id,text),600);
  }
  mount(){window.addEventListener('zcs:preview',this._onPreviewEvent);console.log('[ZCS Preview] Listening');}
  unmount(){window.removeEventListener('zcs:preview',this._onPreviewEvent);this._close();}
  async _onPreviewEvent(e){
    let{result,trigger}=e.detail??{};
    if(!result)return;
    this._result=result;this._text=result.summary??'';this._dirty=false;this._editing=false;
    if(result.id){try{let d=await _getPreviewDraft(result.id);if(d?.text&&d.text!==this._text){this._text=d.text;this._dirty=true;}}catch{}}
    this._render();
  }
  _render(){
    this._removeNode();
    let el=document.createElement('div');el.id='zcs-preview-overlay';el.className='zcs-root zcs-preview-overlay';
    el.innerHTML=buildPreviewHTML(this._result,this._text,this._editing,this._dirty);
    document.body.appendChild(el);
    this._bindEvents(el);
    document.addEventListener('keydown',this._onKeyDown);
    if(this._editing)el.querySelector('#zcs-preview-textarea')?.focus();
  }
  _bindEvents(el){
    el.querySelector('#zcs-preview-close')?.addEventListener('click',()=>this._close());
    el.querySelector('#zcs-btn-cancel')?.addEventListener('click',()=>this._close());
    el.addEventListener('click',e=>{if(e.target===el)this._close();});
    el.querySelector('#zcs-btn-edit')?.addEventListener('click',()=>this._toggleEdit(el));
    el.querySelector('#zcs-preview-textarea')?.addEventListener('input',e=>{
      this._text=e.target.value;
      this._dirty=this._text!==(this._result?.summary??'');
      this._updateDraftBadge(el);
      if(this._result?.id)this._debouncedSave(this._result.id,this._text);
    });
    el.querySelector('#zcs-btn-regenerate')?.addEventListener('click',()=>this._onRegenerate(el));
    el.querySelector('#zcs-btn-inject')?.addEventListener('click',()=>this._onInjectNow(el));
  }
  _toggleEdit(el){
    this._editing=!this._editing;
    let ro=el.querySelector('#zcs-preview-readonly'),ta=el.querySelector('#zcs-preview-textarea'),btn=el.querySelector('#zcs-btn-edit');
    if(this._editing){ro?.setAttribute('hidden','');ta?.removeAttribute('hidden');if(ta)ta.value=this._text;ta?.focus();if(btn)btn.textContent='Done Editing';}
    else{if(ro)ro.textContent=this._text;ta?.setAttribute('hidden','');ro?.removeAttribute('hidden');if(btn)btn.textContent='Edit';}
  }
  _updateDraftBadge(el){el.querySelector('#zcs-draft-badge')?.toggleAttribute('hidden',!this._dirty);}
  async _onRegenerate(el){
    if(this._regenerating)return;
    this._regenerating=true;
    let btn=el.querySelector('#zcs-btn-regenerate');
    if(btn){btn.disabled=true;btn.textContent='Regenerating…';}
    this._setStatus(el,'Re-running summarizer…');
    if(this._result?.id)try{await _clearPreviewDraft(this._result.id);}catch{}
    window.dispatchEvent(new CustomEvent('zcs:summarize-requested',{detail:{trigger:'regenerate',platform:this._result?.platform}}));
    setTimeout(()=>{
      if(!this._regenerating)return;this._regenerating=false;
      let b=document.getElementById('zcs-btn-regenerate');
      if(b){b.disabled=false;b.textContent='Regenerate';}
      this._setStatus(el,'Regeneration timed out — try again.',true);
    },20000);
  }
  async _onInjectNow(el){
    if(this._injecting)return;this._injecting=true;
    let btn=el.querySelector('#zcs-btn-inject');
    if(btn){btn.disabled=true;btn.textContent='Opening new tab…';}
    this._setStatus(el,'Injecting summary…');
    let handler=evt=>{
      window.removeEventListener('zcs:inject-response',handler);this._injecting=false;
      if(evt.detail?.success){
        this._setStatus(el,'Injected! Opening in a new tab.');
        if(this._result?.id)_clearPreviewDraft(this._result.id).catch(()=>{});
        setTimeout(()=>this._close(),900);
      } else {
        if(btn){btn.disabled=false;btn.textContent='Inject Now';}
        this._setStatus(el,`Injection failed: ${evt.detail?.error??'unknown error'}`,true);
      }
    };
    this._onInjectResponse=handler;
    window.addEventListener('zcs:inject-response',handler);
    window.dispatchEvent(new CustomEvent('zcs:inject-requested',{detail:{summary:this._text,platform:this._result?.platform}}));
  }
  _setStatus(el,text,isErr=false){let s=el.querySelector('#zcs-preview-status');if(s){s.textContent=text;s.classList.toggle('zcs-preview-status--error',isErr);s.removeAttribute('hidden');}}
  async _saveDraft(id,text){try{await _savePreviewDraft(id,text);}catch(e){console.warn('[ZCS Preview] Draft save failed:',e.message);}}
  _onKeyDown(e){if(e.key==='Escape')this._close();}
  _close(){
    document.removeEventListener('keydown',this._onKeyDown);
    window.removeEventListener('zcs:inject-response',this._onInjectResponse);
    this._removeNode();this._editing=false;this._regenerating=false;this._injecting=false;
  }
  _removeNode(){document.getElementById('zcs-preview-overlay')?.remove();}
}

async function _getPreviewDraft(id){return new Promise(res=>{chrome.runtime.sendMessage({type:MSG.GET_PREVIEW_DRAFT,payload:{summaryId:id}},r=>res(r?.text??null));});}
async function _savePreviewDraft(id,text){return new Promise(res=>{chrome.runtime.sendMessage({type:MSG.SAVE_PREVIEW_DRAFT,payload:{summaryId:id,text}},r=>res(r));});}
async function _clearPreviewDraft(id){return new Promise(res=>{chrome.runtime.sendMessage({type:MSG.CLEAR_PREVIEW_DRAFT,payload:{summaryId:id}},r=>res(r));});}

function escHtml(s=''){return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function fmtDate(ts){return new Date(ts).toLocaleString(undefined,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});}
function debounce(fn,ms){let t=null;return(...a)=>{clearTimeout(t);t=setTimeout(()=>fn(...a),ms);};}

function buildPreviewHTML(result,text,editing,dirty){
  let platName=PLATFORM_NAMES[result?.platform]??'Unknown';
  let mode=result?.mode==='online'?'Online (Gemini)':'Offline';
  let style=result?.style??'detailed';style=style.charAt(0).toUpperCase()+style.slice(1);
  let tokBefore=result?.tokensBefore??0,tokAfter=result?.tokensAfter??0;
  let compression=tokBefore>0?Math.round((1-tokAfter/tokBefore)*100):0;
  let msgCount=result?.originalMessageCount;
  let draftBadge=dirty?`<span class="zcs-draft-badge" id="zcs-draft-badge">Edited (auto-saved)</span>`:`<span class="zcs-draft-badge" id="zcs-draft-badge" hidden>Edited (auto-saved)</span>`;
  let keptItems=[];
  if(result?.keyDecisions?.length)keptItems.push(`${result.keyDecisions.length} key decision${result.keyDecisions.length===1?'':'s'}`);
  if(result?.pendingTasks?.length)keptItems.push(`${result.pendingTasks.length} pending task${result.pendingTasks.length===1?'':'s'}`);
  keptItems.push('Code blocks & technical terms (verbatim)');
  if(!result?.keyDecisions?.length&&!result?.pendingTasks?.length)keptItems.unshift('Core topic and conversation flow');
  let condensed=tokBefore>0?`${fmtT(Math.max(tokBefore-tokAfter,0))} tokens condensed${msgCount?` across ${msgCount} messages`:''}.`:'Nothing to condense — conversation was already short.';
  return`<div class="zcs-preview-modal" role="dialog" aria-modal="true" aria-labelledby="zcs-preview-title"><div class="zcs-preview-header"><div class="zcs-preview-header-text"><h2 id="zcs-preview-title">Preview Summary</h2><span class="zcs-preview-subtitle">${escHtml(platName)} · ${escHtml(mode)} · ${escHtml(style)}${result?.createdAt?` · ${fmtDate(result.createdAt)}`:''}</span></div><button class="zcs-btn zcs-btn-icon" id="zcs-preview-close" aria-label="Close preview">✕</button></div><div class="zcs-preview-stats"><div class="zcs-stat"><span class="zcs-stat-label">Original</span><span class="zcs-stat-value">${fmtT(tokBefore)} tok${msgCount?` · ${msgCount} msgs`:''}</span></div><div class="zcs-stat"><span class="zcs-stat-label">Summary</span><span class="zcs-stat-value">${fmtT(tokAfter)} tok</span></div><div class="zcs-stat zcs-stat-highlight"><span class="zcs-stat-label">Compression</span><span class="zcs-stat-value">${compression}% smaller</span></div></div><div class="zcs-preview-body"><div class="zcs-preview-col zcs-preview-summary-col"><div class="zcs-preview-col-header"><span>Summary</span>${draftBadge}</div><pre class="zcs-preview-readonly" id="zcs-preview-readonly" ${editing?'hidden':''}>${escHtml(text)}</pre><textarea class="zcs-preview-textarea" id="zcs-preview-textarea" ${editing?'':'hidden'} spellcheck="false">${escHtml(text)}</textarea></div><div class="zcs-preview-col zcs-preview-diff-col"><div class="zcs-preview-col-header"><span>What's Kept vs. Dropped</span></div><div class="zcs-diff-kept"><div class="zcs-diff-label zcs-diff-label--kept">✓ Kept</div><ul>${keptItems.map(i=>`<li>${escHtml(i)}</li>`).join('')}</ul></div><div class="zcs-diff-dropped"><div class="zcs-diff-label zcs-diff-label--dropped">– Condensed away</div><p>${escHtml(condensed)}</p></div></div></div><div class="zcs-preview-footer"><span class="zcs-preview-status" id="zcs-preview-status" hidden></span><div class="zcs-preview-footer-btns"><button class="zcs-btn zcs-btn-secondary" id="zcs-btn-edit">${editing?'Done Editing':'Edit'}</button><button class="zcs-btn zcs-btn-secondary" id="zcs-btn-regenerate">Regenerate</button><button class="zcs-btn zcs-btn-secondary" id="zcs-btn-cancel">Cancel</button><button class="zcs-btn zcs-btn-primary" id="zcs-btn-inject">Inject Now</button></div></div></div>`;
}

/* ── INJECTOR ── */
class Injector{
  constructor(platformId){this.platformId=platformId;this.config=getPlatformConfig(platformId);}
  async inject(summary,opts={}){
    let maxRetries=opts.maxRetries??INJECT_MAX_RETRIES,retryDelay=opts.retryDelayMs??INJECT_RETRY_DELAY;
    let text=`${CONTEXT_RESTORED_HEADER}${summary??''}`;
    let lastErr='Unknown error';
    for(let attempt=1;attempt<=maxRetries;attempt++){
      try{
        let field=await this._waitForField(5000);
        if(!field)lastErr='Input field not found';
        else{if(this._write(field,text))return{success:true,attempts:attempt};lastErr='Write did not stick';}
      }catch(e){lastErr=e.message;}
      console.warn(`[ZCS Injector] Attempt ${attempt}/${maxRetries} failed:`,lastErr);
      if(attempt<maxRetries)await sleep(retryDelay);
    }
    return{success:false,attempts:maxRetries,error:lastErr};
  }
  _waitForField(timeout){
    let sel=this.config?.inputSelector??'textarea, [contenteditable="true"]';
    let interval=250,elapsed=0;
    return new Promise(res=>{let check=()=>{let el=document.querySelector(sel);if(el&&isVisible(el))return res(el);elapsed+=interval;if(elapsed>=timeout)return res(null);setTimeout(check,interval);};check();});
  }
  _write(el,text){
    el.focus();
    if(el.isContentEditable||el.getAttribute('contenteditable')==='true')this._writeEditable(el,text);
    else this._writeInput(el,text);
    return this._verify(el,text);
  }
  _writeEditable(el,text){
    if(!document.execCommand('selectAll',false,null)||!document.execCommand('delete',false,null)||!document.execCommand('insertText',false,text)){
      el.textContent='';
      text.split('\n').forEach((line,i,arr)=>{el.appendChild(document.createTextNode(line));if(i<arr.length-1)el.appendChild(document.createElement('br'));});
      el.dispatchEvent(new InputEvent('input',{bubbles:true,cancelable:true,inputType:'insertText',data:text}));
    }
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  _writeInput(el,text){
    let proto=el.tagName==='TEXTAREA'?window.HTMLTextAreaElement.prototype:window.HTMLInputElement.prototype;
    let setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
    setter?setter.call(el,text):el.value=text;
    el.dispatchEvent(new InputEvent('input',{bubbles:true,cancelable:true,inputType:'insertText',data:text}));
    el.dispatchEvent(new Event('change',{bubbles:true}));
  }
  _verify(el,text){let val=(el.isContentEditable?el.innerText:el.value)??'';return val.length>0&&val.includes(text.slice(0,20).trim());}
}
function isVisible(el){let r=el.getBoundingClientRect();return r.width>0&&r.height>0;}

/* ── EXTRACTION VIA CUSTOM EVENTS ── */
function requestExtraction(){
  return new Promise(res=>{
    let timer=setTimeout(()=>res(null),5000);
    window.addEventListener('zcs:extract-response',e=>{clearTimeout(timer);res(e.detail?.messages??null);},{once:true});
    window.dispatchEvent(new CustomEvent('zcs:extract-request'));
  });
}

/* ── INIT ── */
let detected=detectPlatform(window.location.href);
let currentPlatformId=detected.id;
if(detected.confidence==='low')console.warn('[ZCS Content] Low-confidence detection:',currentPlatformId);

let _warningSystem=null,_preview=null,_extractor=null,_settings=null;

if(currentPlatformId!==PLATFORMS.UNKNOWN){
  chrome.runtime.sendMessage({type:MSG.PLATFORM_DETECTED,payload:{platform:currentPlatformId,url:window.location.href}});
  console.log('[ZCS Content] Platform:',currentPlatformId);
  chrome.runtime.onMessage.addListener(onMessageFromBackground);
  init();
}

async function getSettings(){
  return new Promise(res=>{let t=setTimeout(()=>res({}),3000);chrome.runtime.sendMessage({type:MSG.GET_SETTINGS},r=>{clearTimeout(t);res(r?.settings??{});});});
}

async function init(){
  _extractor=new Extractor(currentPlatformId);
  _settings=await getSettings();
  updateCachedSettings(_settings);
  let config=getPlatformConfig(currentPlatformId);
  _warningSystem=new WarningSystem(currentPlatformId,config);
  _warningSystem.start();
  _preview=new PreviewPanel();
  _preview.mount();

  window.addEventListener('zcs:extract-request',async()=>{
    try{let r=await _extractor.extract();window.dispatchEvent(new CustomEvent('zcs:extract-response',{detail:{messages:r.messages}}));}
    catch{window.dispatchEvent(new CustomEvent('zcs:extract-response',{detail:{messages:[]}}));}
  });

  window.addEventListener('zcs:summarize-requested',async e=>{
    let trigger=e.detail?.trigger;
    try{
      let res=await chrome.runtime.sendMessage({type:MSG.SUMMARIZE_REQUEST,payload:{trigger,platform:currentPlatformId}});
      if(res?.success){
        if(trigger==='auto'&&_settings?.autoInject)autoInject(res.result.summary,res.result.platform);
        else window.dispatchEvent(new CustomEvent('zcs:preview',{detail:{result:res.result,trigger:trigger??'manual'}}));
      } else console.warn('[ZCS Content] Summarize failed:',res?.error);
    }catch(err){console.warn('[ZCS Content] Summarize error:',err.message);}
  });

  window.addEventListener('zcs:inject-requested',e=>{
    chrome.runtime.sendMessage({type:MSG.INJECT_REQUEST,payload:{summary:e.detail?.summary,platform:e.detail?.platform??currentPlatformId}})
      .then(r=>window.dispatchEvent(new CustomEvent('zcs:inject-response',{detail:r})))
      .catch(err=>window.dispatchEvent(new CustomEvent('zcs:inject-response',{detail:{success:false,error:err.message}})));
  });

  checkPendingInjection();
  console.log('[ZCS Content] Initialized');
}

function autoInject(summary,platform){
  chrome.runtime.sendMessage({type:MSG.INJECT_REQUEST,payload:{summary,platform:platform??currentPlatformId}}).catch(e=>console.warn('[ZCS Content] Auto-inject failed:',e.message));
}

async function checkPendingInjection(){
  try{
    let r=await chrome.storage.session.get('pendingInjection');
    let pi=r?.pendingInjection;
    if(!pi||pi.platform!==currentPlatformId)return;
    console.log('[ZCS Content] Found pending injection...');
    let result=await new Injector(currentPlatformId).inject(pi.summary);
    if(result.success)console.log('[ZCS Content] Pending injection succeeded');
    else{console.warn('[ZCS Content] Pending injection failed:',result.error);showToast(result.error);}
    await chrome.storage.session.remove('pendingInjection');
  }catch(e){console.warn('[ZCS Content] Error checking pending injection:',e);}
}

function showToast(errMsg){
  let div=document.createElement('div');div.className='zcs-root zcs-inject-failure-toast';
  div.textContent=`Z Context Switcher: couldn't auto-inject${errMsg?` (${errMsg})`:''}. Copy from the popup instead.`;
  document.body.appendChild(div);setTimeout(()=>div.remove(),8000);
}

function onMessageFromBackground(msg,sender,respond){
  let{type,payload}=msg;
  switch(type){
    case MSG.DO_EXTRACT:
      new Extractor(currentPlatformId).extract()
        .then(r=>{
          // Use the token usage already computed by WarningSystem's periodic recount
          // (it reads the DOM token counter reliably on its own schedule).
          // Do NOT recompute here — extraction scrolls the page which can cause
          // the token counter to be temporarily unavailable, giving a wrong reading.
          const tokenUsage=_warningSystem?._lastUsage??null;
          respond({success:true,messages:r.messages,platform:r.platform,meta:r.meta,tokenUsage});
        })
        .catch(e=>respond({success:false,error:e.message}));
      return true;
    case MSG.DO_INJECT:
      new Injector(currentPlatformId).inject(payload?.summary)
        .then(r=>respond(r)).catch(e=>respond({success:false,error:e.message}));
      return true;
    case MSG.SHOW_PREVIEW:
      window.dispatchEvent(new CustomEvent('zcs:preview',{detail:payload}));
      respond({success:true});break;
    case MSG.DO_EXPORT:
      respond(exportConversation(payload?.format??'md'));break;
    default:
      respond({success:false,error:`Unknown message: ${type}`});
  }
  return true;
}

})();

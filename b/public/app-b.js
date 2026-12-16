import {createLedgerClient,errorText,cachedLedgerView} from './cloud-client.js';
import {taipeiToday} from './model.js';
import {fetchQuote,benchmarkFor} from './quotes.js';
import {parseFolderId,defaultKeyword,latestByAccount,decodeCsv} from './drive-import.js';
import {applyLiveBenchmarkQuotes,benchmarkQuoteTargetIds,simulate0050Scenario} from './benchmark-sim.js';

(function(){
'use strict';
const paths={
home:'<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
trades:'<path d="M4 7h16m-4-4 4 4-4 4M20 17H4m4-4-4 4 4 4"/>',
inventory:'<path d="m3 7 9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10"/>',
reconcile:'<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6m-6 4h6m-6 5 2 2 4-4"/>',
more:'<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
arrow:'<path d="m9 5 7 7-7 7"/>',down:'<path d="m6 9 6 6 6-6"/>',
plus:'<path d="M12 5v14M5 12h14"/>',minus:'<path d="M5 12h14"/>',
close:'<path d="m6 6 12 12M18 6 6 18"/>',
search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
chart:'<path d="M4 3v17h17M8 15v-4m5 4V7m5 8v-6"/>',
wallet:'<rect x="3" y="5" width="18" height="15" rx="2"/><path d="M3 8h18M16 12h5v5h-5z"/>',
cloud:'<path d="M7 18a5 5 0 0 1-1-10 6 6 0 0 1 11-2 5 5 0 0 1 1 12zM12 10v6m-3-3 3 3 3-3"/>',
settings:'<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
bank:'<path d="m3 7 9-4 9 4M3 8h18M5 11v7m7-7v7m7-7v7M3 21h18"/>',
refresh:'<path d="M20 10a8 8 0 0 0-14-5L3 8m0-5v5h5M4 14a8 8 0 0 0 14 5l3-3m0 5v-5h-5"/>',
book:'<path d="M4 3h14a2 2 0 0 1 2 2v16H6a2 2 0 0 1-2-2zm0 14h16M8 7h8m-8 4h5"/>',
key:'<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9m-4 4 3 3m-6 0 2 2"/>',
external:'<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
logout:'<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3"/>'
};
function icon(name){return '<svg viewBox="0 0 24 24" aria-hidden="true">'+(paths[name]||paths.book)+'</svg>';}
const $=s=>document.querySelector(s), fmt=n=>new Intl.NumberFormat('zh-TW',{maximumFractionDigits:2}).format(n), fmt2=n=>new Intl.NumberFormat('zh-TW',{minimumFractionDigits:2,maximumFractionDigits:2}).format(n);
// Shares and trade prices are what gets read first, so they get the large type; amounts and market value sit in the small grey line.
const qtyBig=n=>'<b class="qty">'+fmt(n)+'<i>股</i></b>',pxBig=(p,label='×')=>'<span class="px"><i>'+label+'</i>'+fmt(p)+'</span>';
const esc=x=>String(x??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;");
const money=n=>'NT$ '+fmt(Math.round(n));
const today=()=>taipeiToday();
const slash=d=>String(d||'').replaceAll('-','/'),short=d=>slash(d).slice(5);
const signed=n=>(n>0?'+':n<0?'−':'')+fmt(Math.abs(n));
const pct=(a,b)=>b?(a>=0?'+':'−')+Math.abs(a/b*100).toFixed(1)+'%':'';
const tone=n=>n>0?'up':n<0?'down':'';
let noLedger=false,lastNamespace='',returnForm=null,client=null,state=null,stocks={},accounts=[{id:'all',name:'全部帳戶',full:'所有券商帳戶'}];
let reportTab='overview',page='home',period='7',tradeType='all',query='',composing=false,inventoryTab='held',rebuyCode='',reconTab='open',lastFocus=null,toastTimer,loading=false,authError='',identity=null,authEpoch=0;
let liveQuotes={},liveQuotesMeta={status:'idle',fetchedAt:'',updatedCount:0,failedSymbols:[],error:'',scopeKey:''},liveFetchToken=0,liveSaveBusy=false,simChangePct=0,simMode='conservative',activeLiveBenchmark=null;
function resetLiveBenchmarkState(keepQuotes=false){
 liveFetchToken++;
 if(!keepQuotes)liveQuotes={};
 liveQuotesMeta={status:keepQuotes&&Object.keys(liveQuotes).length?'ready':'idle',fetchedAt:keepQuotes?liveQuotesMeta.fetchedAt:'',updatedCount:keepQuotes?Object.keys(liveQuotes).length:0,failedSymbols:[],error:'',scopeKey:''};
 activeLiveBenchmark=null;
 simChangePct=0;
}
function selected(list){return list.filter(x=>state.account==='all'||x.account===state.account);}
function totals(){let cash=Object.entries(state.cash).filter(([k])=>state.account==='all'||k===state.account).reduce((s,[,v])=>s+v,0),value=0,cost=0,pnl=0,missing=0,lev=0;for(const l of selected(state.lots)){const price=stocks[l.code]?.price,v=price==null?l.basis:l.qty*price;value+=v;if(leveraged(l.code))lev+=v;if(price==null)missing++;else{cost+=l.basis;pnl+=v-l.basis;}}const base=value-lev,total=cash+value,exposed=base+2*lev;return {cash,value,cost,pnl,total,missing,base,lev,exposed,exposure:total>0?exposed/total:null};}
// 曝險 (jack): 0050 類 counts once, 正2 類 (leveraged 2x ETFs such as 00631L) counts twice.
// 曝險比例 = (0050 類市值 + 正2 類市值 × 2) ÷ 總資產. 持股比例 = a stock's market value ÷ all stock market value.
// Lent shares (借券賣出) have already left the lots, so exposure is net of open borrows.
function leveraged(code){const s=stocks[code];return /^\d{4,5}L$/i.test(s?.symbol||'')||/正2/.test(s?.name||'');}
const ratio=r=>r==null||!isFinite(r)?'—':(r*100).toFixed(1)+'%';
const holdingValue=g=>stocks[g.code]?.price!=null?g.qty*stocks[g.code].price:g.cost;
function exposureMix(t){return t.exposed>0?'0050 類 '+ratio(t.base/t.exposed)+' · 正2 類 '+ratio(2*t.lev/t.exposed):'—';}
function exposureBar(t){const scale=Math.max(1,t.exposure||0),w=x=>(t.total>0?Math.max(0,x/t.total*100/scale):0).toFixed(1);return '<div class="exposure"><div class="exposure-line"><span>等值 0050</span><b>'+fmt(Math.round(t.exposed))+'</b><small>曝險比例 <b>'+ratio(t.exposure)+'</b></small></div><div class="exposure-bar" aria-hidden="true"><i style="width:'+w(t.base)+'%"></i><i class="lev" style="width:'+w(2*t.lev)+'%"></i></div><div class="exposure-legend"><span><i></i>0050 類 '+fmt(Math.round(t.base))+'</span><span><i class="lev"></i>正2 類 '+fmt(Math.round(t.lev))+' × 2</span></div><p class="exposure-mix">曝險組成 '+exposureMix(t)+'</p></div>';}
function recent(){return selected(state.trades).slice().sort((a,b)=>b.date.localeCompare(a.date)||(b.time||'00:00').localeCompare(a.time||'00:00')||b.recorded.localeCompare(a.recorded));}
const CASH_NAMES={deposit:'入金',withdraw:'出金',dividend:'股息',interest:'利息'},CASH_ICONS={deposit:'入',withdraw:'出',dividend:'息',interest:'利'};
function typeName(t){return CASH_NAMES[t.type]||(t.type==='buy'?'買進':'賣出');}
function tradeRow(t,fullDate){if(t.cash){const when=[fullDate?short(t.date):'',accountName(t.account)].filter(Boolean).join(' · ');return '<button class="trade-row" data-trade="'+esc(t.id)+'"><span class="trade-icon cash">'+CASH_ICONS[t.type]+'</span><span class="trade-main"><strong>'+(t.calibration?'餘額校準（'+CASH_NAMES[t.type]+'）':CASH_NAMES[t.type])+'</strong><small>'+esc(when)+(t.note?' · '+esc(t.note):'')+'</small></span><span class="trade-end"><b>'+(t.net<0?'−':'+')+fmt(Math.abs(t.net))+'</b><small>現金</small></span></button>';}const when=[fullDate?short(t.date):'',t.time||(fullDate?'':'時間未填')].filter(Boolean).join(' ');return '<button class="trade-row" data-trade="'+esc(t.id)+'"><span class="trade-icon '+t.type+(t.dayTrade?' day':'')+'">'+(t.dayTrade?(t.type==='buy'?'沖買':'沖賣'):t.type==='buy'?'買':'賣')+'</span><span class="trade-main"><strong>'+esc(stockName(t.code))+'<span class="code">'+esc(ticker(t.code))+'</span></strong><small>'+(t.borrow==='REBUY_FILL'||coverParts(t).length?esc(borrowTag(t))+pnlText(t)+' · '+esc(when):esc(borrowTag(t))+esc(when)+' · '+pnlText(t))+' · '+esc(accountName(t.account))+'</small></span><span class="trade-end">'+qtyBig(t.qty)+pxBig(t.price)+'</span></button>';}
function go(next){closeSheet(false);page=next;render();document.documentElement.scrollTop=0;document.body.scrollTop=0;requestAnimationFrame(()=>window.scrollTo({top:0,behavior:'instant'}));}
// Realized P&L per trade: sells from their buy matches, borrow covers from their cycle fills. Cached per ledger state.
const pnlCache=new WeakMap();
function realizedMap(){let m=pnlCache.get(state);if(m)return m;m=new Map();for(const [id,rows] of Object.entries(state.matches))m.set(id,rows.reduce((s,r)=>s+r.profit,0));for(const c of state.cycles)for(const f of c.fills)m.set(f.id,(m.get(f.id)||0)+f.profit);pnlCache.set(state,m);return m;}
function realized(t){return t.cash?null:realizedMap().get(t.id)??null;}
// A plain buy has nothing realized yet, so it shows what its remaining shares are worth against cost at the latest quote.
function unrealized(t){const lots=state.lots.filter(l=>l.buyTx===t.id||l.source===t.id);if(!lots.length)return null;const price=stocks[t.code]?.price;if(price==null)return null;return lots.reduce((s,l)=>s+l.qty*price-l.basis,0);}
function pnlText(t){const r=realized(t);if(r!=null)return '損益 <span class="'+tone(r)+'">'+signed(Math.round(r))+'</span>';if(t.type==='sell')return t.borrow==='BORROW_SELL'?'回補後計損益':'尚未配對';const u=unrealized(t);return u==null?(state.lots.some(l=>l.buyTx===t.id||l.source===t.id)?'未實現 缺報價':'已全部賣出'):'未實現 <span class="'+tone(u)+'">'+signed(Math.round(u))+'</span>';}
function render(){ $('#brand-icon').innerHTML=icon('chart');$('#nav').hidden=!state;$('#account-switch').hidden=!state;if(!state){$('#nav').innerHTML='';$('#main').innerHTML=authView();return;}const scope=scopeLabel();$('#account-switch').innerHTML='<span>'+esc(scope)+'</span>'+icon('down');$('#account-switch').setAttribute('aria-label','切換帳本與帳戶，目前：'+scope);const tabs=[['home','首頁'],['trades','交易'],['inventory','庫存'],['reconcile','對帳'],['more','更多']],navPage=page==='reports'?'more':page;$('#nav').innerHTML=tabs.map(([id,name])=>'<button data-page="'+id+'" class="'+(id===navPage?'active':'')+'" '+(id===navPage?'aria-current="page"':'')+'>'+icon(id)+'<span>'+name+'</span></button>').join('');$('#main').innerHTML=({home,trades:tradePage,inventory:inventoryPage,reconcile:reconcilePage,more:morePage,reports:reportsPage}[page])();}
function home(){const t=totals(),rows=recent().slice(0,3),pending=issues(),rebuy=buybacks(),lent=openCycles(),count=pending.length+rebuy.length+lent.length;
return '<p class="eyebrow">資產總覽 · '+esc(slash(today()))+'</p>'
+'<section class="hero"><p class="eyebrow">'+(t.missing?'總資產估值':'總資產')+'</p><div class="amount"><span class="currency">NT$</span>'+fmt(t.total)+'</div><p class="hero-pnl '+tone(t.pnl)+'">'+(t.cost?(t.pnl>0?'▲ ':t.pnl<0?'▼ ':'')+fmt(Math.abs(t.pnl))+'（'+pct(t.pnl,t.cost)+'）':'待取得報價')+'<span>未實現損益</span></p><div class="hero-grid"><div><span>'+(t.missing?'庫存估值':'股票市值')+'</span><b>'+fmt(t.value)+'</b></div><div><span>帳上現金</span><b>'+fmt(t.cash)+'</b></div></div>'+exposureBar(t)+'</section>'
+(t.missing?'<p class="hint hero-hint">'+t.missing+' 筆庫存缺報價，估值暫以剩餘成本計算。</p>':'')+'<div class="quote-bar" style="margin:0 0 14px"><span>'+esc(quoteStamp())+'</span><button class="link" data-refresh-quotes>'+icon('refresh')+'更新報價</button></div>'
+(count?'<section class="todo" aria-label="待處理"><p class="todo-title">'+count+' 件待處理</p>'+(pending.length?'<button class="task" data-page="reconcile"><span><strong>'+pending.length+' 筆對帳異常</strong><small>'+(pending.some(l=>l.duplicates?.length)?'其中 '+pending.filter(l=>l.duplicates?.length).length+' 筆是券商紀錄重複匯入':'檢查缺漏、股數、費用或金額')+'</small></span>'+icon('arrow')+'</button>':'')+(rebuy.length?'<button class="task" data-show-rebuy><span><strong>'+rebuy.length+' 筆等待買回</strong><small>查看買回計畫</small></span>'+icon('arrow')+'</button>':'')+(lent.length?'<button class="task" data-show-rebuy><span><strong>'+lent.length+' 筆借券待回補</strong><small>查看借券任務</small></span>'+icon('arrow')+'</button>':'')+'</section>':'')
+'<div class="quick"><button class="buy-button" data-new="buy">'+icon('plus')+'記買進</button><button class="sell-button" data-new="sell">'+icon('minus')+'記賣出</button></div><div class="cash-row"><button data-new-cash="deposit">入金</button><button data-new-cash="withdraw">出金</button><button data-new-cash="dividend">股息／利息</button></div>'
+'<button class="task day-zone" data-day-zone><span><strong>當沖專區</strong><small>'+dayZoneLine()+'</small></span>'+icon('arrow')+'</button>'
+'<section><div class="section-title"><h2>最近交易</h2><button class="link" data-page="trades">全部交易'+icon('arrow')+'</button></div>'+(rows.length?'<div class="list">'+rows.map(t=>tradeRow(t,true)).join('')+'</div>':'<div class="empty">這個帳戶還沒有買賣紀錄</div>')+'</section>'
+'<p class="quiet">共用正式帳本 · 上次載入 '+esc(stamp(state.updatedAt))+'</p>';}
// Home line for 當沖專區: today's day trades in the selected account, and how many sell shares are still not offset.
// Covers the same latest 3 days as the zone, so a leftover from an earlier day stays visible until it is handled.
function dayZoneLine(){const days=dayZoneDates(),list=selected(state.trades).filter(t=>t.dayTrade&&days.includes(t.date));if(!list.length)return '最近沒有當沖 · 記沖買、沖賣';const rest=list.filter(t=>t.type==='sell').reduce((n,t)=>n+t.qty-(t.dayOffset||0),0),pnl=list.reduce((n,t)=>n+(state.matches[t.id]||[]).filter(m=>m.dayTrade).reduce((s,m)=>s+m.profit,0),0);return '最近 '+days.length+' 天 '+list.length+' 筆 · 損益 '+signed(Math.round(pnl))+(rest?' · 沖賣剩 '+fmt(rest)+' 股':'');}
function matchingTrades(){const since=new Date(today()+'T00:00:00Z');since.setUTCDate(since.getUTCDate()-(period==='today'?0:period==='7'?6:29));const min=since.toISOString().slice(0,10);return recent().filter(t=>(period==='all'||t.date>=min)&&(tradeType==='all'||(tradeType==='cash'?t.cash:t.type===tradeType))&&(!query||(t.cash?[typeName(t),t.note]:[ticker(t.code),stockName(t.code),t.note]).join(' ').toLowerCase().includes(query.trim().toLowerCase())));}
function tradePage(){return '<div class="page-head"><h1>交易紀錄</h1><button class="link" data-new="buy">'+icon('plus')+'記一筆</button></div>'+
'<label class="search">'+icon('search')+'<input id="trade-search" type="search" placeholder="搜尋股票名稱、代號或備註" aria-label="搜尋交易" value="'+esc(query)+'"></label>'+
'<div class="tabs period" role="group" aria-label="期間">'+[['today','今天'],['7','7 天'],['30','30 天'],['all','全部']].map(([id,name])=>'<button class="'+(period===id?'active':'')+'" data-period="'+id+'" aria-pressed="'+(period===id)+'">'+name+'</button>').join('')+'</div>'+
'<div id="trade-results">'+tradeResults()+'</div>';}
function tradeResults(){const trades=matchingTrades(),groups=new Map(),now=today(),yesterday=new Date(new Date(now+'T00:00:00Z').valueOf()-86400000).toISOString().slice(0,10);trades.forEach(t=>{if(!groups.has(t.date))groups.set(t.date,[]);groups.get(t.date).push(t);});
return '<div class="filter-line"><div class="chips" role="group" aria-label="買賣">'+[['all','全部'],['buy','買進'],['sell','賣出'],['cash','現金']].map(([id,name])=>'<button class="chip '+(tradeType===id?'active':'')+'" data-type="'+id+'" aria-pressed="'+(tradeType===id)+'">'+name+'</button>').join('')+'</div><small>'+trades.length+' 筆</small></div>'+
(groups.size?Array.from(groups).map(([date,rows])=>{const day=rows.map(realized).filter(v=>v!=null);return '<div class="date-label">'+(date===now?'今天 ':date===yesterday?'昨天 ':'')+esc(slash(date))+(day.length?'<span>'+(date===now?'今日損益 ':'當日損益 ')+'<b class="'+tone(day.reduce((s,v)=>s+v,0))+'">'+signed(Math.round(day.reduce((s,v)=>s+v,0)))+'</b></span>':'')+'</div><div class="list">'+rows.map(t=>tradeRow(t,false)).join('')+'</div>';}).join(''):'<div class="empty">'+icon('search')+'沒有符合條件的交易</div>');}
function stockGroups(){const groups=new Map();selected(state.lots).forEach(l=>{const g=groups.get(l.code)||{code:l.code,qty:0,cost:0,lots:[]};g.qty+=l.qty;g.cost+=l.basis;g.lots.push(l);groups.set(l.code,g);});const list=Array.from(groups.values()).sort((a,b)=>holdingValue(b)-holdingValue(a)),all=list.reduce((s,g)=>s+holdingValue(g),0);list.forEach(g=>{g.share=all>0?holdingValue(g)/all:null;});return list;}
// Highest price first, then the larger position; jack reads these lists by price.
const byPrice=(price,qty)=>(a,b)=>price(b)-price(a)||qty(b)-qty(a);
function rebuyCodes(){const seen=new Map();for(const x of [...buybacks(),...selected(state.cycles)])if(!seen.has(x.code))seen.set(x.code,stockName(x.code));return Array.from(seen);}
function rebuyFilter(){const codes=rebuyCodes();if(rebuyCode&&!codes.some(([c])=>c===rebuyCode))rebuyCode='';return codes.length>1?'<div class="chips rebuy-filter" role="group" aria-label="篩選股票"><button class="chip '+(rebuyCode?'':'active')+'" data-rebuy-code="" aria-pressed="'+!rebuyCode+'">全部</button>'+codes.map(([c,n])=>'<button class="chip '+(rebuyCode===c?'active':'')+'" data-rebuy-code="'+esc(c)+'" aria-pressed="'+(rebuyCode===c)+'">'+esc(n)+'</button>').join('')+'</div>':'';}
function rebuyRow(r){const now=stocks[r.code]?.price;return '<button class="stock-row" data-rebuy="'+esc(r.id)+'"><span class="trade-main"><strong>'+esc(stockName(r.code))+'<span class="code">'+esc(ticker(r.code))+'</span></strong><small>'+short(r.date)+' · 參考買回 '+fmt(r.target)+(now==null?'':now<=Number(r.target)?' · <b class="hit">已到價 '+fmt(now)+'</b>':' · 現價 '+fmt(now))+'</small></span><span class="trade-end">'+qtyBig(r.qty)+pxBig(r.price,'賣')+'</span></button>';}
function inventoryPage(){const t=totals(),groups=stockGroups(),allRebuy=buybacks(),allLent=openCycles(),filter=inventoryTab==='rebuy'?rebuyFilter():'',pick=x=>!rebuyCode||x.code===rebuyCode,rebuy=allRebuy.filter(pick).sort(byPrice(r=>Number(r.price),r=>Number(r.qty))),lent=allLent.filter(pick).sort(byPrice(c=>c.price,c=>c.remaining)),closed=selected(state.cycles).filter(c=>c.remaining<=0&&pick(c));
return '<div class="page-head"><h1>我的庫存</h1></div><div class="summary-strip"><div><small>'+(t.missing?'庫存估值':'股票市值')+'</small><b>'+fmt(t.value)+'</b></div><div><small>未實現損益</small><b class="'+tone(t.pnl)+'">'+signed(t.pnl)+'</b></div><div class="strip-foot"><span>曝險比例 <b>'+ratio(t.exposure)+'</b></span><small>等值 0050 '+fmt(Math.round(t.exposed))+'（正2 × 2）</small></div></div>'
+'<div class="tabs"><button class="'+(inventoryTab==='held'?'active':'')+'" data-inventory-tab="held" aria-pressed="'+(inventoryTab==='held')+'">持有中 '+groups.length+'</button><button class="'+(inventoryTab==='rebuy'?'active':'')+'" data-inventory-tab="rebuy" aria-pressed="'+(inventoryTab==='rebuy')+'">待買回 '+(allRebuy.length+allLent.length)+'</button></div>'+filter
+(inventoryTab==='held'?(groups.length?'<div class="col-head"><span>股票 · 持股比例 · 市值 · 損益</span><span>股數 · 均價</span></div><div class="list">'+groups.map(g=>{const stock=stocks[g.code],has=stock?.price!=null,value=has?g.qty*stock.price:g.cost,pnl=value-g.cost;return '<button class="stock-row" data-stock="'+esc(g.code)+'"><span class="trade-main"><strong>'+esc(stockName(g.code))+'<span class="code">'+esc(ticker(g.code))+'</span><span class="share">'+ratio(g.share)+'</span></strong><small>市值 '+fmt(value)+' · '+(has?'<span class="'+tone(pnl)+'">'+signed(pnl)+'（'+pct(pnl,g.cost)+'）</span>':'缺報價')+'</small></span><span class="trade-end">'+qtyBig(g.qty)+pxBig(Math.round(g.cost/g.qty*100)/100,'均')+'</span></button>';}).join('')+'</div>':'<div class="empty">目前沒有可賣庫存</div>')
:((rebuy.length?(lent.length?'<h3 class="mini-heading">買回計畫</h3>':'')+'<div class="list">'+rebuy.map(rebuyRow).join('')+'</div>':lent.length?'':'<div class="empty">目前沒有待買回的股票</div>')
 +(lent.length?'<h3 class="mini-heading">借券待回補</h3><div class="list">'+lent.map(cycleRow).join('')+'</div>':'')
 +(closed.length?'<details class="details"><summary>已結清的借券 '+closed.length+' 筆</summary><div class="list">'+closed.slice().reverse().map(cycleRow).join('')+'</div></details>':'')))
+'<div class="quote-bar"><span>'+esc(quoteStamp())+'</span><button class="link" data-refresh-quotes>'+icon('refresh')+'更新報價</button></div>';}
function openCycles(){return selected(state.cycles).filter(c=>c.remaining>0);}
function cycleRow(c){return '<button class="stock-row" data-cycle="'+esc(c.id)+'"><span class="trade-main"><strong>'+esc(stockName(c.code))+'<span class="code">'+esc(ticker(c.code))+'</span></strong><small>'+esc(cycleTag(c))+' · '+(c.remaining>0?'待回補（共借 '+fmt(c.qty)+' 股）':'已結清')+(c.filled?' · 已回補損益 <span class="'+tone(c.profit)+'">'+signed(c.profit)+'</span>':'')+'</small></span><span class="trade-end">'+qtyBig(c.remaining>0?c.remaining:c.qty)+pxBig(c.price,'借賣')+'</span></button>';}
function cycleSheet(id){const c=state.cycles.find(x=>x.id===id);if(!c)return;sheet('借券任務','<p class="notice">'+esc(stockName(c.code))+' · '+esc(ticker(c.code))+' · '+(c.remaining>0?'還有 '+fmt(c.remaining)+' 股待回補':'已全部回補')+'</p><dl class="definition"><div><dt>借券賣出</dt><dd>'+esc(slash(c.date))+' · '+fmt(c.qty)+' 股 × '+fmt(c.price)+'</dd></div><div><dt>券商帳戶</dt><dd>'+esc(accountName(c.account))+'</dd></div><div><dt>任務名稱</dt><dd>'+esc(cycleTag(c))+'</dd></div><div><dt>借出來源</dt><dd>'+esc(lentText(c))+'</dd></div><div><dt>已回補</dt><dd>'+fmt(c.filled)+' 股'+(c.filled?' · 均價 '+fmt(c.avg):'')+'</dd></div>'+(c.filled?'<div><dt>已回補損益</dt><dd class="'+tone(c.profit)+'">'+signed(c.profit)+'</dd></div>':'')+'</dl>'+(c.fills.length?'<h3 class="mini-heading">回補紀錄</h3><div class="list">'+c.fills.map(f=>'<button class="trade-row" data-trade="'+esc(f.id)+'"><span class="trade-main"><strong>'+esc(slash(f.date))+'</strong><small>'+fmt(f.qty)+' 股 × '+fmt(f.price)+'</small></span><span class="trade-end"><b class="'+tone(f.profit)+'">'+signed(f.profit)+'</b><small>損益</small></span></button>').join('')+'</div>':'')+(c.remaining>0?'<button class="primary wide buy" style="margin-top:16px" data-cycle-buy="'+esc(c.id)+'">記錄借券回補</button>':'')+'<button class="link" style="margin-top:10px" data-trade="'+esc(c.id)+'">查看借券賣出交易'+icon('arrow')+'</button>');}
// "06/30 買 105" for a buy id (sourceTransactionId or buyTransactionId).
function lotLabel(id){const t=state.trades.find(x=>x.id===id),l=state.lots.find(x=>x.source===id||x.buyTx===id);return t||l?short(t?.date||l.date)+' 買 '+fmt(t?.price??l.cost):id;}
function quoteStamp(){const times=stockGroups().map(g=>stocks[g.code]?.quoteTime).filter(Boolean).sort();return times.length?'報價更新於 '+stamp(times.at(-1)):'還沒有報價';}
function reconcilePage(){const all=reconItems(),open=all.filter(x=>!x.settled),done=all.filter(x=>x.settled),list=reconTab==='open'?open:done,labels={MISSING_IN_APP:'帳本缺少紀錄',MISSING_IN_BROKER:'缺少券商紀錄',FEE_TAX_DIFF:'費稅不一致',AMOUNT_DIFF:'金額不一致',PARTIAL_MATCHED:'股數不一致',MATCHED:'已相符',AUTO_GROUP_MATCHED:'已相符'},amount=v=>v===null||v===undefined||v===''||!Number.isFinite(Number(v))?'—':fmt(v),dupes=open.flatMap(l=>l.duplicates||[]),dupLinks=open.filter(l=>l.duplicates?.length).length;
return '<div class="page-head"><h1>對帳</h1></div><div class="tabs"><button class="'+(reconTab==='open'?'active':'')+'" data-recon-tab="open" aria-pressed="'+(reconTab==='open')+'">異常 '+open.length+'</button><button class="'+(reconTab==='done'?'active':'')+'" data-recon-tab="done" aria-pressed="'+(reconTab==='done')+'">已完成 '+done.length+'</button></div>'
+(reconTab==='open'&&dupes.length?'<div class="notice" style="margin-bottom:14px"><b>'+dupLinks+' 筆異常是券商紀錄重複匯入</b><br>同一筆成交（同委託書號、股數、價格）被匯入了兩次，券商端股數變成兩倍。移除後來重複的那份就會對上，帳本交易不會變動。<button class="primary wide" style="margin-top:12px" data-remove-dupes>移除 '+dupes.length+' 筆重複的券商紀錄</button></div>':'')
+(list.length?list.slice(0,60).map(l=>'<section class="recon-card"><div class="stock-head"><strong>'+esc(stockName(l.securityId))+'<span class="code">'+esc(ticker(l.securityId))+'</span></strong><span class="tag '+(l.settled?'good':'warning')+'">'+esc(l.brokerAcceptedAt?'已採用券商金額':l.duplicates?.length?'券商紀錄重複':labels[l.matchStatus]||l.matchStatus)+'</span></div><p>'+esc(slash(l.tradeDate))+' · '+esc(accountName(l.brokerAccountId))+'</p>'+(l.duplicates?.length?'<p class="hint">'+l.duplicates.map(d=>'委託書號 '+esc(d.orderNo)+' 在 '+esc(slash(String(d.importedAt).slice(0,10)))+' 又匯入一次').join('；')+'</p>':'')+reconSides(l,amount)+(l.settled?'':'<div class="recon-footer"><span>差異 '+(Number.isFinite(Number(l.diffNetAmount))?signed(l.diffNetAmount):'—')+'</span><button class="link" data-recon-review="'+esc(l.key)+'">檢查'+icon('arrow')+'</button></div>')+'</section>').join('')+(list.length>60?'<p class="quiet">只顯示前 60 筆，其餘請到 A 版查看。</p>':''):'<div class="empty">'+(reconTab==='open'?'這個帳戶沒有對帳異常':'還沒有已完成的對帳')+'</div>')
+(()=>{const n=acceptable().length;return n>1?'<button class="secondary wide" style="margin-top:16px" data-accept-all>全部採用券商金額（'+n+' 筆費稅或金額差異）</button>':'';})()
+'<div class="sheet-actions" style="margin-top:16px"><button class="primary" data-import>'+icon('cloud')+'匯入券商 CSV</button><button class="secondary" data-reload>'+icon('refresh')+'重新對帳</button></div><button class="link" style="margin-top:10px" data-batches>匯入紀錄與模板'+icon('arrow')+'</button>';}
// Each side of a reconciliation as shares × average price, with the net amount underneath in small type.
function reconSide(rows){const n=rows.reduce((s,r)=>s+r.shares,0);return n?qtyBig(n)+pxBig(Math.round(rows.reduce((s,r)=>s+r.shares*r.price,0)/n*100)/100):'<b class="qty">—</b>';}
function reconSides(l,amount){return '<div class="recon-grid"><div><small>帳本</small>'+reconSide(l.appRows||[])+'<small>金額 '+amount(l.appNetAmount)+'</small></div><div><small>券商</small>'+reconSide(l.brokerRows||[])+'<small>金額 '+amount(l.brokerNetAmount)+'</small></div></div>';}
function acceptable(){return issues().filter(l=>['FEE_TAX_DIFF','AMOUNT_DIFF'].includes(l.matchStatus)&&l.brokerExecutionId&&!l.brokerAcceptedAt);}
// A's 匯入: the 國泰 CSV (header row with 股名、日期、成交股數) or a JSON ledger; reconciliation reruns on save.
function importSheet(){if(needAccounts())return;const acc=state.account!=='all'?state.account:accounts.find(a=>a.id!=='all').id;sheet('匯入券商紀錄',driveBox()+'<p class="eyebrow sheet-eyebrow">從這台裝置選檔案</p><form id="import-form"><div id="form-error" role="alert"></div><div class="form-field"><label for="i-account">券商帳戶</label>'+selectAccounts('account','i-account',acc)+'</div><div class="form-field"><label for="i-type">檔案類型</label><select id="i-type" name="sourceType"><option value="BROKER_CSV">券商對帳單 CSV（國泰格式）</option><option value="JSON_LEDGER">JSON 交易帳本</option></select></div><div class="form-field"><label for="i-file">檔案</label><input id="i-file" name="file" type="file" accept=".csv,.json,.txt,text/csv,application/json" required></div><p class="hint">和 A 版相同：券商 CSV 只會記錄成交明細並重新對帳，不會直接新增交易；重複的列會自動略過。JSON 帳本會新增交易。</p><div class="sticky-submit"><button class="primary wide" type="submit">開始匯入</button></div></form>');}
// Broker CSVs are usually UTF-8; fall back to Big5 when the UTF-8 read has no CSV header and contains replacement characters.
async function readImportFile(file){return decodeCsv(await file.arrayBuffer());}
async function submitImport(f){if(!f.reportValidity())return;const file=f.elements.file.files[0];if(!file)return;const text=await readImportFile(file),before=state.reconciliation.filter(l=>!l.settled).length;
 submitForm(f,{kind:'importFile',account:f.elements.account.value,sourceType:f.elements.sourceType.value,text,filename:file.name},next=>{const b=next.batches[0],open=next.reconciliation.filter(l=>!l.settled).length;toast('匯入完成：新增 '+(b?.created||0)+' 筆'+(b?.duplicate?'，重複略過 '+b.duplicate+' 筆':'')+'；對帳異常 '+open+' 筆');if(open!==before){reconTab='open';go('reconcile');}});}
function batchesSheet(){const list=state.batches;sheet('匯入紀錄','<div class="list">'+(list.length?list.map(b=>'<div class="menu-row"><span><strong>'+esc(b.filename||'(未命名)')+'</strong><small>'+esc([b.sourceType==='JSON_LEDGER'?'JSON 帳本':'券商 CSV',accountName(b.account),b.from?(b.from===b.to?slash(b.from):slash(b.from)+'～'+slash(b.to)):'','新增 '+b.created+(b.duplicate?' · 重複 '+b.duplicate:'')].filter(Boolean).join(' · '))+'</small></span><button class="link" data-delete-batch="'+esc(b.id)+'">刪除</button></div>').join(''):'<div class="empty">還沒有匯入紀錄</div>')+'</div>'
 +'<p class="eyebrow sheet-eyebrow">匯入模板</p><div class="list">'+state.templates.map(t=>'<div class="menu-row"><span><strong>'+esc(t.name)+'</strong><small>'+esc((state.brokers.find(b=>b.id===t.brokerId)?.name||'券商')+(t.isDefault?' · 預設':''))+'</small></span>'+(t.isDefault?'':'<button class="link" data-delete-template="'+esc(t.id)+'">刪除</button>')+'</div>').join('')+'</div><p class="hint">和 A 版一樣，匯入目前依國泰 CSV 的欄位名稱判讀；模板會保存欄位對應設定。</p><button class="secondary wide" data-new-template>新增模板</button>');}
function templateForm(){sheet('新增匯入模板','<form id="template-form"><div id="form-error" role="alert"></div><div class="form-field"><label for="tp-name">模板名稱</label><input id="tp-name" name="name" required></div><div class="form-field"><label for="tp-broker">券商</label><select id="tp-broker" name="brokerId">'+state.brokers.map(b=>'<option value="'+esc(b.id)+'">'+esc(b.name)+'</option>').join('')+'</select></div><div class="form-field"><label for="tp-map">欄位對應 JSON <small>選填，留白沿用國泰</small></label><textarea id="tp-map" name="mapping" placeholder=\'{"tradeDate":"日期","shares":"成交股數"}\'></textarea></div><div class="sticky-submit"><button class="primary wide" type="submit">新增模板</button></div></form>');}
function menu(iconName,title,sub,attr){return '<button class="menu-row" '+attr+'>'+icon(iconName)+'<span><strong>'+title+'</strong><small>'+sub+'</small></span>'+icon('arrow')+'</button>';}
function morePage(){const p=state.portfolios.find(p=>p.id===state.portfolioId);return '<div class="page-head"><h1>更多</h1></div><div class="profile"><div class="avatar">'+esc((state.user.name||'J').slice(0,1))+'</div><div><strong>'+esc(state.user.name)+'</strong><small>'+esc(state.user.email)+'</small></div></div>'
+'<section class="menu-section"><p class="eyebrow">我的帳本</p><div class="list">'+menu('chart','報表與匯出','0050 基準、損益、PDF 與 Excel','data-page="reports"')+menu('chart','資產摘要','庫存與現金配置','data-report')+menu('wallet','現金餘額','依券商帳戶查看','data-cash')+menu('book','切換帳本與帳戶',esc(scopeLabel()),'data-scope')+menu('chart','股票清單','新增、修改股票與類型','data-stocks')+'</div></section>'
+'<section class="menu-section"><p class="eyebrow">轉帳與設定</p><div class="list">'+menu('wallet','現金轉帳','券商帳戶之間移動現金','data-transfers')+menu('inventory','股票轉戶','記錄帳戶之間的股票移轉','data-positions')+menu('bank','帳本與券商帳戶','新增、改名、停用','data-structure')+menu('settings','費率與帳本設定','手續費、交易稅、預設股票','data-fees')+'</div></section>'
+'<section class="menu-section"><p class="eyebrow">資料與同步</p><div class="alert">B 版的買賣會寫入正式帳本。舊 A 版同步可能覆蓋這裡的修改：在 B 修改前請關閉 A 分頁，回 A 使用前先按「從 Firebase 載入」。</div><div class="list">'+menu('refresh','重新載入雲端資料','上次載入 '+esc(stamp(state.updatedAt)),'data-reload')+menu('cloud','資料備份','JSON 備份、還原與 Google Drive','data-backups')+menu('cloud','連線與儲存狀態','Firebase · A、B 共用資料','data-backup')+menu('external','開啟 A 版','切換完成前仍可使用','data-original')+'</div></section>'
+'<section class="menu-section"><p class="eyebrow">帳號</p><div class="list">'+(client?.nativeAuth.isOwner()?menu('key','登入方式','Google 與 Email／密碼','data-native-settings'):'')+menu('logout','登出','清除這台裝置上的畫面資料','data-logout')+'</div></section>';}
function toast(msg,ms=3300){clearTimeout(toastTimer);$('#live').innerHTML='<div class="toast">'+esc(msg)+'</div>';toastTimer=setTimeout(()=>{$('#live').innerHTML='';},ms);}
function closeSheet(restore=true){if(!$('#sheets').firstChild)return;$('#sheets').innerHTML='';$('#app').inert=false;document.body.style.overflow='';if(restore&&lastFocus?.isConnected)lastFocus.focus();}
function sheet(title,body){lastFocus=document.activeElement;$('#app').inert=true;document.body.style.overflow='hidden';$('#sheets').innerHTML='<div class="overlay"><section class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title"><div class="sheet-handle"></div><header class="sheet-head"><h2 id="sheet-title">'+esc(title)+'</h2><button class="close" data-close aria-label="關閉">'+icon('close')+'</button></header>'+body+'</section></div>';setTimeout(()=>$('.sheet .close')?.focus(),0);}
function scopeLabel(){const p=state.portfolios.find(p=>p.id===state.portfolioId),acc=state.account==='all'?'全部帳戶':accountName(state.account);return state.portfolios.length>1?(p?.name||'投資帳本')+' · '+acc:acc;}
function scopeSheet(){sheet('帳本與帳戶',(state.portfolios.length>1?'<p class="eyebrow sheet-eyebrow">投資帳本</p><div class="list">'+state.portfolios.map(p=>'<button class="menu-row" data-portfolio="'+esc(p.id)+'" aria-pressed="'+(p.id===state.portfolioId)+'">'+icon('book')+'<span><strong>'+esc(p.name)+'</strong><small>'+(p.id===state.portfolioId?'目前使用':'切換查看')+'</small></span>'+(p.id===state.portfolioId?'<span class="tag good">使用中</span>':'')+'</button>').join('')+'</div>':'')+'<p class="eyebrow sheet-eyebrow">券商帳戶</p><div class="list">'+accounts.map(a=>'<button class="menu-row" data-account="'+esc(a.id)+'" aria-pressed="'+(state.account===a.id)+'">'+icon(a.id==='all'?'wallet':'bank')+'<span><strong>'+esc(a.full)+'</strong><small>'+(state.account===a.id?'目前選用':'切換查看')+'</small></span>'+(state.account===a.id?'<span class="tag good">使用中</span>':'')+'</button>').join('')+'</div>');}
function tradeDetail(id){const t=state.trades.find(x=>x.id===id);if(!t)return;
 if(t.cash)return sheet(CASH_NAMES[t.type]+'明細','<div class="detail-lead"><span class="trade-icon cash">'+CASH_ICONS[t.type]+'</span><div><strong>'+CASH_NAMES[t.type]+'</strong><small>'+esc(accountName(t.account))+'</small></div></div><div class="big-detail">'+(t.net<0?'−':'+')+money(Math.abs(t.net))+'</div><dl class="definition"><div><dt>日期</dt><dd>'+esc(slash(t.date))+'</dd></div><div><dt>券商帳戶</dt><dd>'+esc(accountName(t.account))+'</dd></div><div><dt>備註</dt><dd>'+esc(t.note||'—')+'</dd></div><div><dt>記帳時間</dt><dd>'+esc(stamp(t.recorded))+'</dd></div></dl><button class="primary wide" data-edit="'+esc(t.id)+'">編輯'+CASH_NAMES[t.type]+'</button><button class="danger-link" data-delete="'+esc(t.id)+'">刪除這筆'+CASH_NAMES[t.type]+'</button>');
 const tags=[t.dayTrade?(t.type==='buy'?'沖買（當沖買進）':'沖賣（當沖賣出）'):'',t.borrow==='BORROW_SELL'?'借券賣出':t.borrow?'借券回補':'',t.rebuyIds?'買回':'',t.linked&&!t.rebuyIds?'已配對':'',t.aligned?'已採用券商金額':''].filter(Boolean);
 sheet('交易明細','<div class="detail-lead"><span class="trade-icon '+t.type+(t.dayTrade?' day':'')+'">'+(t.dayTrade?(t.type==='buy'?'沖買':'沖賣'):t.type==='buy'?'買':'賣')+'</span><div><strong>'+esc(stockName(t.code))+'</strong><small>'+esc(ticker(t.code))+(tags.length?' · '+esc(tags.join('、')):'')+'</small></div></div><div class="big-detail qp-big"><span>'+fmt(t.qty)+'<i>股</i></span><span><i>×</i>'+fmt(t.price)+'</span><span class="hint" style="display:block">股數 × 成交價</span></div><dl class="definition"><div><dt>'+(t.type==='buy'?'含費用總支出':'扣費用淨收款')+'</dt><dd>'+money(Math.abs(t.net))+'</dd></div><div><dt>成交日期</dt><dd>'+esc(slash(t.date))+'</dd></div><div><dt>成交時間</dt><dd>'+esc(t.time||'未填')+'</dd></div><div><dt>券商帳戶</dt><dd>'+esc(accountName(t.account))+'</dd></div><div><dt>手續費／交易稅</dt><dd>'+fmt(t.fee)+' / '+fmt(t.tax)+'</dd></div><div><dt>策略分類</dt><dd>'+esc(categoryName(t.category))+'</dd></div><div><dt>備註</dt><dd>'+esc(t.note||'—')+'</dd></div><div><dt>記帳時間</dt><dd>'+esc(stamp(t.recorded))+'</dd></div></dl>'+tradeLinks(t)+'<button class="primary wide" data-edit="'+esc(t.id)+'">編輯交易</button>'+(t.linked||t.aligned||t.borrow?'<p class="hint" style="margin-top:12px">修改金額會重新計算配對、買回與損益'+(t.aligned?'，已採用的券商金額需重新確認':'')+'。</p>':'')+(t.refd?'<p class="hint">'+(t.borrow==='BORROW_SELL'?'這筆借券賣出已有回補，要刪除請先刪掉回補紀錄。':'這筆交易被其他賣出、借券或買回引用，要刪除請先處理那些紀錄。')+'</p>':'<button class="danger-link" data-delete="'+esc(t.id)+'">刪除這筆交易</button>'));}
// Which borrow a cover went to. Borrows on the same day at the same price get #1, #2 in the order they were recorded.
function cycleTag(c){const twins=state.cycles.filter(x=>x.code===c.code&&x.account===c.account&&x.date===c.date&&x.price===c.price).sort((a,b)=>String(a.created).localeCompare(String(b.created)));return short(c.date)+' 借賣 @'+fmt(c.price)+(twins.length>1?' #'+(twins.indexOf(c)+1):'');}
// The parts one broker trade was saved as: a 借券回補 over several borrows is one REBUY_FILL per borrow (plus a normal buy for extra shares), saved together.
function coverParts(t){if(t.type!=='buy'||t.cash)return [];const at=Date.parse(t.recorded);if(!at)return [];const parts=state.trades.filter(x=>x.type==='buy'&&!x.cash&&x.account===t.account&&x.code===t.code&&x.date===t.date&&x.price===t.price&&x.time===t.time&&Math.abs(Date.parse(x.recorded)-at)<3000).sort((a,b)=>String(a.recorded).localeCompare(String(b.recorded)));return parts.length>1&&parts.some(x=>x.borrow==='REBUY_FILL')?parts:[];}
function partText(x){const c=x.borrow==='REBUY_FILL'?state.cycles.find(y=>y.id===x.cycle):null;return c?'回補 '+cycleTag(c):'多買轉一般庫存';}
// Short tag for a trade row: which borrow a cover went to, and "(1/2)" when one broker trade was saved as several parts.
function borrowTag(t){if(t.dayTrade)return (t.type==='buy'?'沖買':'沖賣')+' · ';if(t.borrow==='BORROW_SELL')return '借券賣出 · ';const parts=coverParts(t),n=parts.length?'（'+(parts.indexOf(t)+1)+'/'+parts.length+'）':'';const c=t.borrow==='REBUY_FILL'?state.cycles.find(y=>y.id===t.cycle):null;return c?'回補 '+cycleTag(c).replace(' 借賣 @',' @')+n+' · ':t.borrow?'借券回補 · ':n?'多買轉庫存'+n+' · ':'';}
function partsList(t){const parts=coverParts(t);if(!parts.length)return '';const total=parts.reduce((s,x)=>s+x.qty,0);return '<h3 class="mini-heading">同一筆成交 '+fmt(total)+' 股，分成 '+parts.length+' 筆</h3><div class="list">'+parts.map((x,i)=>'<button class="trade-row" data-trade="'+esc(x.id)+'"'+(x.id===t.id?' aria-current="true"':'')+'><span class="trade-main"><strong>'+(i+1)+'. '+esc(partText(x))+(x.id===t.id?' · 目前這筆':'')+'</strong><small>'+fmt(x.qty)+' 股 × '+fmt(x.price)+'</small></span></button>').join('')+'</div>';}
// Where a borrow's shares come from now: lots are handed out by trade date, as in A, so a partly covered borrow keeps its first lots.
function lentText(c){return c.lent?.length?'借自 '+c.lent.map(x=>lotLabel(x.id).replace(' 買 ',' 買@')+' 的 '+fmt(x.shares)+' 股').join('、'):'原借自 '+(c.sources.split(',').filter(Boolean).map(lotLabel).join('、')||'—');}
// What a trade is tied to: the buys a sell was matched to (A 配對), a borrow cycle, or cost exchanges on a buy.
function tradeLinks(t){
 if(t.borrow==='BORROW_SELL'){const c=state.cycles.find(x=>x.id===t.id);return c?'<h3 class="mini-heading">借券任務</h3><button class="lot" style="width:100%;text-align:left" data-cycle="'+esc(c.id)+'"><span><b>'+(c.remaining>0?'待回補 '+fmt(c.remaining)+' 股':'已全部回補')+'</b><small>'+esc(lentText(c))+'</small></span>'+icon('arrow')+'</button>':'';}
 if(t.borrow==='REBUY_FILL'||coverParts(t).length){const c=t.borrow==='REBUY_FILL'?state.cycles.find(x=>x.id===t.cycle):null;return (c?'<h3 class="mini-heading">這筆回補的是</h3><button class="lot" style="width:100%;text-align:left" data-cycle="'+esc(c.id)+'"><span><b class="qp">'+esc(cycleTag(c))+' · 共借 '+fmt(c.qty)+' 股</b><small>這筆回補 '+fmt(t.qty)+' 股 · '+(c.remaining>0?'還有 '+fmt(c.remaining)+' 股待回補':'已全部回補')+'</small></span>'+icon('arrow')+'</button>':'')+partsList(t);}
 if(t.type==='sell'){const rows=state.matches[t.id]||[],matched=rows.reduce((n,m)=>n+m.qty,0),rest=t.qty-(t.dayOffset||0);return '<h3 class="mini-heading">配對的買進</h3>'+(t.dayTrade?'<p class="hint">當天當沖沖掉 '+fmt(t.dayOffset||0)+' 股'+(rest>0?'，沒沖掉的 '+fmt(rest)+' 股扣庫存並列入買回計畫':'，已全部沖掉')+'。</p>':'')+(rows.length?rows.map(m=>'<div class="lot"><span><b class="qp">'+fmt(m.qty)+' 股 × '+fmt(m.price)+'</b><small>'+(m.dayTrade?'當沖沖銷':esc(short(m.date))+' 買進')+' · 已實現損益 <span class="'+tone(m.profit)+'">'+signed(m.profit)+'</span></small></span></div>').join(''):'<p class="hint">還沒有配對到買進。</p>')+(matched<t.qty?'<p class="hint">配對 '+fmt(matched)+' / '+fmt(t.qty)+' 股'+(t.dayTrade?'，還沒配到的要等當天當沖買進或補庫存':'')+'。</p>':'')+(rest>0&&t.dayTrade?'<p class="hint">沒沖掉的 '+fmt(rest)+' 股可以：配對庫存算損益（預設，可調整），或轉成借自己的券（之後用借券回補買回）。</p><div class="sheet-actions" style="margin:4px 0 14px"><button class="secondary" data-match-edit="'+esc(t.id)+'">配對庫存算損益</button><button class="secondary" data-day-borrow="'+esc(t.id)+'">轉成借自己的券</button></div>':rest>0?'<button class="secondary wide" style="margin:4px 0 14px" data-match-edit="'+esc(t.id)+'">調整配對</button>':'');}
 if(t.dayTrade&&t.type==='buy'){const left=state.lots.filter(l=>l.buyTx===t.id).reduce((n,l)=>n+l.qty,0);return '<p class="hint">當沖買進：當天沖掉 '+fmt(t.qty-left)+' 股'+(left>0?'，沒沖掉的 '+fmt(left)+' 股留在庫存':'')+'。</p>';}
 const ex=state.exchanges.filter(x=>x.source===t.id||x.targets.some(y=>y.id===t.id));
 return ex.length?'<p class="hint">這批庫存有 '+ex.length+' 筆成本交換，成本已調整；可到庫存頁的股票明細查看。</p>':'';}
function matchSheet(id){const t=state.trades.find(x=>x.id===id);if(!t)return;const options=client.sellOptions({account:t.account,code:t.code,date:t.date,id:t.id}),ids=t.sources.split(',');
 sheet('調整配對','<form id="match-form" data-id="'+esc(t.id)+'"><div id="form-error" role="alert"></div><p class="notice">'+esc(slash(t.date))+' 賣出 '+esc(stockName(t.code))+' '+fmt(t.qty)+' 股 × '+fmt(t.price)+'</p>'+(options.length?'<fieldset class="lots"><legend>要配對哪幾批買進 · 依勾選順序扣除</legend>'+options.map(o=>'<label class="lot"><input type="checkbox" name="source" value="'+esc(o.value)+'" '+(ids.includes(o.value)?'checked':'')+'><span><b class="qp">'+fmt(o.shares)+' 股 × '+fmt(o.price)+'</b><small>'+esc(short(o.date))+' 買 · 可配對</small></span></label>').join('')+'</fieldset>':'<p class="hint">成交日期前沒有可配對的買進。</p>')+(t.dayTrade?'<p class="hint">當天當沖已沖掉 '+fmt(t.dayOffset||0)+' 股，這裡只配沒沖掉的 '+fmt(t.qty-(t.dayOffset||0))+' 股。</p>':'')+'<div class="form-field"><label for="m-shares">配對股數</label><input id="m-shares" name="shares" type="number" inputmode="numeric" min="1" max="'+(t.qty-(t.dayOffset||0))+'" step="1" value="'+(t.manual||t.qty-(t.dayOffset||0))+'" required></div><p class="hint">和 A 版「儲存配對」相同，存檔後重新計算已實現損益與買回計畫。</p><div class="sticky-submit"><button class="primary wide" type="submit">儲存配對</button></div></form>');}

const CATEGORY_NAMES={LONG_TERM:'長期持有',TRADING:'交易部位',CORE:'核心持股',REBUY:'買回'};
function categoryName(v){return CATEGORY_NAMES[v]||v||'—';}
function heldCodes(account){return [...new Set(state.lots.filter(l=>l.account===account).map(l=>l.code))].filter(c=>stocks[c]);}
function form(type='buy',code='',id='',keep={}){
 if(needAccounts())return;
 if(!Object.keys(stocks).length)return securitySheet({type,...keep});
 const old=id?state.trades.find(x=>x.id===id):null;type=old?.type||type;const sell=type==='sell';
 // A's 買入用途: a new buy is 一般買進, a buy-back of open 買回計畫 (several allowed), or a 借券回補 of open borrows (several allowed, extra shares become a normal buy).
 const kind=sell||old?'':keep.buyKind||(keep.borrow==='day'?'day':keep.rebuyIds?'rebuy':keep.cycle?'cycle':'new');
 const cyc=old?.borrow==='REBUY_FILL'?state.cycles.find(c=>c.id===old.cycle):null;
 const borrowSell=old?old.borrow==='BORROW_SELL':sell&&keep.borrow==='sell';
 // 當沖: offset by the same day's day-trade trades first; what is left becomes inventory (buy) or a normal sell (sell).
 const daySell=old?sell&&!!old.dayTrade:sell&&(keep.borrow==='day'||keep.buyKind==='day'),dayTrade=daySell||(old?!!old.dayTrade:kind==='day');
 const lockPlace=!!old?.rebuyIds||!!old?.borrow;
 const openRebuy=state.rebuy,openCyc=state.cycles.filter(c=>c.remaining>0);
 const from=kind==='rebuy'&&keep.rebuyIds?openRebuy.find(r=>r.id===String(keep.rebuyIds).split(',')[0]):kind==='cycle'&&keep.cycle?openCyc.find(c=>c.id===String(keep.cycle).split(',')[0]):null;
 const holder=code&&state.account==='all'?accounts.find(a=>a.id!=='all'&&heldCodes(a.id).includes(code)):null;
 const acc=old?.account||from?.account||keep.account||(state.account==='all'?(holder||accounts.find(a=>a.id!=='all')).id:state.account);
 const pool=kind==='rebuy'?openRebuy.filter(r=>r.account===acc):kind==='cycle'?openCyc.filter(c=>c.account===acc):[],poolCodes=[...new Set(pool.map(x=>x.code))].filter(c=>stocks[c]);
 const held=heldCodes(acc),codes=lockPlace?[old.code]:sell&&!old&&!daySell&&held.length?held:poolCodes.length?poolCodes:Object.keys(stocks);
 const symbol=old?.code||(codes.includes(code)?code:'')||(codes.includes(from?.code)?from.code:'')||(codes.includes(keep.code)?keep.code:'')||codes[0];
 if(old&&!accounts.some(a=>a.id===acc))return toast('這筆交易的帳戶已停用，請在 A 版處理。');
 // Highest price first, like A's sortByRebuyTargetDesc; same price, newest sell first.
 const picks=pool.filter(x=>x.code===symbol).sort((x,y)=>(kind==='rebuy'?y.target-x.target:y.price-x.price)||String(y.date).localeCompare(String(x.date))),want=String((kind==='rebuy'?keep.rebuyIds:keep.cycle)||'').split(',').filter(Boolean);
 // Chosen in the order they were ticked: A deducts the buy-back shares from the first pick, then the next.
 let chosen=want.map(id=>picks.find(x=>x.id===id)).filter(Boolean);if(!chosen.length&&picks.length===1&&!Object.hasOwn(keep,'rebuyIds')&&!Object.hasOwn(keep,'cycle'))chosen=picks.slice();
 const pickQty=chosen.reduce((s,x)=>s+(kind==='cycle'?x.remaining:x.qty),0),buyBack=kind==='rebuy'||!!old?.rebuyIds;
 const cat=buyBack?'REBUY':old?.category||(dayTrade&&!keep.dayCategory?'TRADING':keep.category)||'LONG_TERM',cats=Object.keys(CATEGORY_NAMES).concat(Object.hasOwn(CATEGORY_NAMES,cat)?[]:[cat]);
 const price=old?.price||(symbol===keep.code&&keep.price)||(kind==='rebuy'&&chosen[0]?.target)||stocks[symbol]?.price||(kind==='cycle'&&chosen[0]?.price)||'',qty=old?.qty||keep.qty||pickQty||100,word=dayTrade?(sell?'當沖賣出':'當沖買進'):borrowSell?'借券賣出':cyc||kind==='cycle'?'借券回補':kind==='rebuy'?'買回':sell?'賣出':'買進';
 const minDate=chosen.map(x=>x.date).sort().pop()||cyc?.date||'',accountChoices=accounts.filter(a=>a.id!=='all'&&(!lockPlace||a.id===acc));
 const dayHint='<p class="hint kind-hint">當沖暫買賣：同一天、同帳戶、同股票的當沖買進和當沖賣出，先互相沖掉算損益：可以勾要沖對方的哪幾筆（依勾選順序；先賣後買時在當沖買進勾），沒勾就照成交時間（沒填時間依記帳順序）。當天沒沖掉的，買進變一般庫存；賣出再扣庫存（高價優先，可到交易明細「調整配對」）並列入買回計畫。</p>';
 const kindTab=(attr,v,label,on)=>'<button type="button" class="'+(on?'active':'')+'" '+attr+'="'+v+'" aria-pressed="'+on+'">'+label+'</button>',count=n=>n?' '+n:'';
 const kindTabs=kind?'<div class="tabs kind-tabs" role="group" aria-label="買入用途">'+kindTab('data-buy-kind','new','一般買進',kind==='new')+kindTab('data-buy-kind','rebuy','買回計畫'+count(openRebuy.filter(r=>r.account===acc).length),kind==='rebuy')+kindTab('data-buy-kind','cycle','借券回補'+count(openCyc.filter(c=>c.account===acc).length),kind==='cycle')+kindTab('data-buy-kind','day','當沖',kind==='day')+'</div>'+(kind==='day'?dayHint:'')
  :sell&&!old?'<div class="tabs kind-tabs" role="group" aria-label="賣出方式">'+kindTab('data-sell-kind','','一般賣出',!borrowSell&&!daySell)+kindTab('data-sell-kind','sell','借券賣出',borrowSell)+kindTab('data-sell-kind','day','當沖',daySell)+'</div>'+(daySell?dayHint:'')+(borrowSell?'<p class="hint kind-hint">股票借出賣掉，之後用「借券回補」買回；庫存不會配對結清，也不列入買回計畫。</p>':''):'';
 const pickList=kind==='rebuy'||kind==='cycle'?(picks.length?'<fieldset class="lots buy-picks"><legend>'+(kind==='rebuy'?'回補哪幾筆買回計畫':'回補哪幾筆借券')+' · 依勾選順序扣除</legend><input type="hidden" name="pickOrder" value="'+esc(chosen.map(x=>x.id).join(','))+'">'+picks.map(x=>'<label class="lot"><input type="checkbox" name="'+(kind==='rebuy'?'rebuyPick':'cyclePick')+'" value="'+esc(x.id)+'" data-shares="'+(kind==='cycle'?x.remaining:x.qty)+'" data-target="'+esc(kind==='rebuy'?x.target:'')+'" data-date="'+esc(x.date)+'" data-label="'+esc(kind==='cycle'?cycleTag(x):short(x.date)+' @'+fmt(x.price))+'" data-sell="'+esc(kind==='cycle'?x.price:'')+'"'+(chosen.includes(x)?'checked':'')+'><i class="rank" aria-hidden="true"></i><span>'+(kind==='rebuy'?'<b class="qp">待買回 '+fmt(x.qty)+' 股</b><small>'+esc(short(x.date))+' 以 '+fmt(x.price)+' 賣出 · 參考買回價 '+fmt(x.target)+'</small>':'<b class="qp">'+esc(cycleTag(x))+'</b><small>待回補 '+fmt(x.remaining)+' 股（共借 '+fmt(x.qty)+'）· '+esc(lentText(x))+'</small>')+'</span><em></em></label>').join('')+'<p class="hint" id="pick-summary"></p><p class="hint">可複選，先勾的先扣；股數可自由填，不必剛好等於待'+(kind==='rebuy'?'買回':'回補')+'股數'+(kind==='cycle'?'，多買的記為一般買進（庫存）':'')+'。</p></fieldset>'
  :'<p class="hint">這個帳戶沒有'+(kind==='rebuy'?'待買回的計畫':'待回補的借券')+'，請改選一般買進或其他帳戶。</p>'):'';
 sheet(old?'編輯'+word:kind==='rebuy'?'記錄買回':'記一筆'+word,'<form id="trade-form" class="'+type+'" data-edit-id="'+esc(id)+'" data-lots-touched="'+(old?'1':'')+'" data-linked="'+(old&&(old.linked||old.aligned||old.borrow)?'1':'')+'"><div id="form-error" role="alert"></div><input type="hidden" name="buyKind" value="'+kind+'"><input type="hidden" name="borrow" value="'+(borrowSell?'sell':daySell?'day':'')+'"><input type="hidden" name="dayTrade" value="'+(dayTrade?'1':'')+'">'
 +'<div class="tabs type-tabs"><button type="button" class="'+(!sell?'active':'')+'" data-form-type="buy" aria-pressed="'+!sell+'" '+(old?'disabled':'')+'>買進</button><button type="button" class="'+(sell?'active':'')+'" data-form-type="sell" aria-pressed="'+sell+'" '+(old?'disabled':'')+'>賣出</button></div><input type="hidden" name="type" value="'+type+'">'+kindTabs
 +'<div class="form-field"><label for="f-account">券商帳戶</label><select id="f-account" name="account">'+accountChoices.map(a=>'<option value="'+esc(a.id)+'" '+(acc===a.id?'selected':'')+'>'+esc(a.full)+'</option>').join('')+'</select></div>'
 +'<div class="form-field"><label for="f-stock">股票'+(sell&&!old&&!daySell&&held.length?' <small>只列這個帳戶有庫存的</small>':'')+'</label><select id="f-stock" name="code">'+codes.map(k=>'<option value="'+esc(k)+'" '+(symbol===k?'selected':'')+'>'+esc(stocks[k].symbol+' '+stocks[k].name)+'</option>').join('')+'</select>'+(!lockPlace&&!sell?'<button type="button" class="link" data-new-security>'+icon('plus')+'清單沒有？新增股票</button>':'')+'<p class="avail" id="availability"></p></div>'+pickList
 +'<div class="form-pair"><div class="form-field"><label for="f-date">成交日期</label><input id="f-date" name="date" type="date" max="'+today()+'" '+(minDate?'min="'+esc(minDate)+'" ':'')+'value="'+esc(old?.date||keep.date||today())+'" required></div><div class="form-field"><label for="f-time">成交時間 <small>選填</small></label><input id="f-time" name="time" type="time" value="'+esc(old?.time||keep.time||'')+'"></div></div>'
 +'<div class="form-pair"><div class="form-field"><label for="f-price">成交價格</label><input id="f-price" name="price" type="number" inputmode="decimal" min="0.01" step="0.01" value="'+price+'" required></div><div class="form-field"><label for="f-qty">股數</label><input id="f-qty" name="qty" type="number" inputmode="numeric" min="1" step="1" value="'+qty+'" required></div></div>'
 +'<div id="sell-options"></div><div class="form-preview"><span id="estimate-label"></span><b id="estimate"></b></div>'
 +'<details class="details"><summary>手續費、交易稅、分類與備註</summary><div class="form-pair"><div class="form-field"><label for="f-fee">手續費</label><input id="f-fee" name="fee" type="number" inputmode="numeric" min="0" step="0.01" value="'+esc(old?.fee??keep.fee??'')+'" placeholder="依帳本費率估算"></div><div class="form-field"><label for="f-tax">交易稅</label><input id="f-tax" name="tax" type="number" inputmode="numeric" min="0" step="0.01" value="'+esc(old?.tax??keep.tax??'')+'" placeholder="依帳本費率估算"></div></div><p class="hint">留白使用帳本的券商費率；填寫時採用實際金額。</p><div class="form-field"><label for="f-category">策略分類</label><select id="f-category" name="category">'+(buyBack?['REBUY']:cats).map(v=>'<option value="'+esc(v)+'" '+(cat===v?'selected':'')+'>'+esc(categoryName(v))+'</option>').join('')+'</select></div><div class="form-field"><label for="f-note">備註</label><textarea id="f-note" name="note">'+esc(old?.note||keep.note||'')+'</textarea></div></details>'
 +(cyc?'<p class="notice">回補 '+esc(slash(cyc.date))+' 以 '+fmt(cyc.price)+' 借券賣出的 '+fmt(cyc.qty)+' 股，'+(old?'這筆回補 '+fmt(old.qty)+' 股，':'')+'目前還有 '+fmt(cyc.remaining)+' 股待回補。</p>':'')
 +(old?.dayTrade?'<p class="hint">這筆是當沖'+(sell?'賣出':'買進')+'，存檔後會重新計算當天的沖銷'+(sell?'；改了股數、價格或日期，原本調整過的配對會重設':'')+'。</p>':'')
 +(old?.borrow?'<p class="hint">借券交易的帳戶與股票不能更改；股數、日期與借出來源會依 A 版規則重新檢查。</p>':'')
 +(old&&(old.linked||old.aligned)?'<p class="hint">這筆交易已被配對或對帳。修改金額或股數會重新計算配對、買回與損益'+(old.aligned?'，已採用的券商金額需重新確認':'')+'。</p>':'')
 +'<p class="hint">會存入 A、B 共用的正式帳本。</p><div class="sticky-submit"><button class="primary wide '+type+'" type="submit">儲存'+word+'</button></div></form>');
 updateEstimate(true);
}
function updateEstimate(rebuild=false){const f=$('#trade-form');if(!f)return;const sell=f.elements.type.value==='sell';
 if(rebuild&&formFields().dayTrade){const d=formFields();if(sell){f._options=[];f._dayHeld=client.sellOptions(d).reduce((s,o)=>s+o.shares,0);}renderDayPicks(f,d);}
 else if(!sell&&rebuild)$('#sell-options').innerHTML='';
 if(sell&&rebuild&&!formFields().dayTrade){const d=formFields(),lend=d.borrow==='sell',options=lend?client.borrowOptions(d):client.sellOptions(d),old=state.trades.find(t=>t.id===d.id),ids=((lend?old?.borrowSources:old?.sources)||'').split(',');f._options=options;if(lend&&old)f.dataset.srcOrder=ids.join(',');
  $('#sell-options').innerHTML=options.length?'<fieldset class="lots"><legend>'+(lend?'從哪幾批庫存借出 · 依勾選順序扣除':'從哪幾批賣出 · 高價優先')+'</legend>'+options.map(o=>'<label class="lot"><input type="checkbox" name="source" value="'+esc(o.value)+'" data-shares="'+o.shares+'" '+(old&&ids.includes(o.value)?'checked':'')+'><span><b class="qp">'+fmt(o.shares)+' 股 × '+fmt(o.price)+'</b><small>'+esc(short(o.date))+' 買 · '+(lend?'可借':'可賣')+'</small></span><em></em></label>').join('')+'<p class="hint">沒動過勾選時，會依高價優先自動取足夠股數。</p></fieldset>':'<p class="hint">成交日期前這個帳戶沒有'+(lend?'可借出的':'可賣')+'庫存。</p>';}
 if(sell&&!f.dataset.lotsTouched)autoPickLots(f);
 const d=formFields(),gross=Number(d.qty)*Number(d.price),fees=Number(d.fee)+Number(d.tax);
 $('#estimate').textContent=money(sell?gross-fees:gross+fees);$('#estimate-label').textContent=sell?'扣費用預估淨收款':'含費用預估支出';
 if(d.dayTrade)updateDayPicks(f,d);
 if(sell&&d.dayTrade){const held=f._dayHeld||0;$('#availability').innerHTML=held?'庫存可扣 <b>'+fmt(held)+' 股</b>（當天沒沖掉的才扣）':'這個帳戶目前沒有庫存，要當天當沖買進沖掉';}
 else if(sell){const options=f._options||[],total=options.reduce((s,o)=>s+o.shares,0),cost=options.reduce((s,o)=>s+o.shares*o.price,0),picked=Array.from(f.querySelectorAll('[name="source"]:checked')).reduce((s,x)=>s+Number(x.dataset.shares),0);
  $('#availability').innerHTML=total?(d.borrow==='sell'?'可借 <b>':'可賣 <b>')+fmt(total)+' 股</b> · 均價 '+fmt(Math.round(cost/total*100)/100)+(picked<Number(d.qty)?' · <span class="warn">已勾選只夠 '+fmt(picked)+' 股</span>':''):(d.borrow==='sell'?'這個帳戶沒有可借出的庫存':'這個帳戶沒有可賣庫存');
  let left=Number(d.qty);const order=sourceIds(f),inputs=Array.from(f.querySelectorAll('#sell-options [name="source"]'));inputs.forEach(x=>{x.closest('.lot').querySelector('em').textContent='';});
  order.forEach((id,i)=>{const x=inputs.find(y=>y.value===id);if(!x)return;const n=Number(x.dataset.shares),use=Math.max(0,Math.min(n,left));left-=use;x.closest('.lot').querySelector('em').textContent=(d.borrow==='sell'&&order.length>1?(i+1)+'. ':'')+(use?(d.borrow==='sell'?'借 ':'')+fmt(use)+' 股':'不扣');});}
 else{const old=state.trades.find(t=>t.id===d.id),cash=(state.cash[d.account]||0)+(old&&old.type==='buy'&&old.account===d.account?-old.net:0),left=cash-(gross+fees);
  $('#availability').innerHTML='此帳戶現金 '+money(cash)+(gross>0&&left<-0.5?' · <span class="warn">現金不足，存入後會是 '+money(left)+'，之後賣出或入金補回</span>':'');updatePicks(f,Number(d.qty)||0);}}
// Shows how many shares each picked buy-back plan or borrow takes, in pick order, like A's 扣除順序.
function updatePicks(f,qty){const kind=f.elements.buyKind.value,box=$('#pick-summary');if(!box)return;
 const ids=pickedIds(f,kind==='rebuy'?'rebuyPick':'cyclePick').split(',').filter(Boolean),inputs=Array.from(f.querySelectorAll('.buy-picks input[data-shares]'));let left=qty,total=0;const parts=[];
 inputs.forEach(x=>{const l=x.closest('.lot'),rank=l.querySelector('.rank');l.classList.toggle('picked',x.checked);if(rank)rank.textContent=x.checked&&ids.length>1?ids.indexOf(x.value)+1:'';l.querySelector('em').textContent='';});
 ids.forEach((id,i)=>{const x=inputs.find(y=>y.value===id);if(!x)return;const n=Number(x.dataset.shares),use=Math.max(0,Math.min(n,left));left-=use;total+=n;const px=Number(f.elements.price.value),gain=x.dataset.sell&&px>0&&use?Math.round(use*(Number(x.dataset.sell)-px)):null;x.closest('.lot').querySelector('em').innerHTML=(use?'扣 '+fmt(use)+' 股':'不扣')+(gain!=null?'<small style="display:block;font-weight:400" class="'+tone(gain)+'">損益約 '+signed(gain)+'</small>':'');parts.push((ids.length>1?(i+1)+'. ':'')+x.dataset.label+' 扣 '+fmt(use)+' 股');});
 f.dataset.summary=kind==='cycle'&&ids.length?parts.map(p=>p.replace(/^\d+\. /,'')).filter(p=>!/扣 0 股$/.test(p)).map(p=>p.replace(' 扣 ',' 回補 ')).join('、')+(left>0?'，另 '+fmt(left)+' 股轉庫存':''):'';
 box.innerHTML=!ids.length?'':(ids.length>1?'扣除順序：'+esc(parts.join(' → '))+'。':'')+(left>0?(kind==='cycle'?'多出的 '+fmt(left)+' 股記為一般買進（庫存），分類依下方「策略分類」。':'多出的 '+fmt(left)+' 股記為一般庫存。'):total>qty?'還有 '+fmt(total-qty)+' 股留著待'+(kind==='rebuy'?'買回':'回補')+'。':'剛好全部回補。');}
// Ticking buy-back plans keeps their order; untouched shares, price and earliest date follow the picks.
function syncPicks(f){const kind=f.elements.buyKind.value,ids=pickedIds(f,kind==='rebuy'?'rebuyPick':'cyclePick').split(',').filter(Boolean),inputs=ids.map(id=>f.querySelector('.buy-picks input[value="'+CSS.escape(id)+'"]')).filter(Boolean);
 if(!f.dataset.qtyTouched&&inputs.length)f.elements.qty.value=inputs.reduce((s,x)=>s+Number(x.dataset.shares),0);
 if(!f.dataset.priceTouched&&inputs[0]?.dataset.target)f.elements.price.value=inputs[0].dataset.target;
 const min=inputs.map(x=>x.dataset.date).sort().pop()||'';if(min)f.elements.date.min=min;else f.elements.date.removeAttribute('min');}
// What the user already typed, carried over when the form is rebuilt (type switch, sell account change).
function formSnapshot(f){const e=f.elements;return {account:e.account.value,code:e.code.value,date:e.date.value,time:e.time.value,price:e.price.value,qty:e.qty.value,fee:e.fee.value,tax:e.tax.value,category:e.category.value,note:e.note.value,borrow:e.borrow.value,buyKind:e.buyKind.value,dayCategory:(e.borrow.value==='day'||e.buyKind.value==='day')&&e.category.value!=='TRADING'};}
function autoPickLots(f){f.dataset.srcOrder='';let left=Number(f.elements.qty.value)||0;f.querySelectorAll('[name="source"]').forEach(x=>{x.checked=left>0;if(x.checked)left-=Number(x.dataset.shares);});}

function financialEdit(f){const old=state.trades.find(t=>t.id===f.dataset.editId);if(!old)return false;const d=formFields();return d.date!==old.date||d.account!==old.account||d.code!==old.code||Number(d.qty)!==old.qty||Number(d.price)!==old.price||Number(d.fee)!==old.fee||Number(d.tax)!==old.tax||(old.type==='sell'&&!old.dayTrade&&d.sources!==(old.borrow==='BORROW_SELL'?old.borrowSources:old.sources));}
function submitTrade(f){if(!f.reportValidity())return;
 const kind=f.elements.buyKind.value;if((kind==='rebuy'&&!pickedIds(f,'rebuyPick'))||(kind==='cycle'&&!pickedIds(f,'cyclePick'))){f.querySelector('#form-error').innerHTML='<div class="error">'+(kind==='rebuy'?'請勾選要回補哪幾筆買回計畫，或改選一般買進。':'請勾選要回補哪幾筆借券，或改選一般買進。')+'</div>';f.querySelector('#form-error').scrollIntoView({block:'nearest'});return;}
 // Like A's double confirmation: a second tap is needed before amounts on a matched trade are recomputed.
 if(f.dataset.linked&&f.dataset.confirmed!=='1'&&financialEdit(f)){f.dataset.confirmed='1';f.querySelector('#form-error').innerHTML='<div class="alert">修改這筆已配對的交易會重新計算庫存配對、買回與損益。確認無誤請再按一次「確認修改」。</div>';f.querySelector('[type="submit"]').textContent='確認修改';f.querySelector('#form-error').scrollIntoView({block:'nearest'});return;}
 const b=f.querySelector('[type="submit"]'),who=client.user?.uid;const label=b.textContent;b.disabled=true;b.textContent='正在儲存…';f.querySelector('#form-error').innerHTML='';client.commit({kind:'upsertTransaction',id:f.dataset.editId,fields:formFields()}).then(next=>{if(client.user?.uid!==who)return;setState(next);if(f.isConnected)closeSheet(false);render();const done=client.syncing?'已儲存，正在同步到雲端':'已儲存到共用帳本';f.dataset.summary&&!f.dataset.editId?toast(done+'：'+f.dataset.summary,7000):toast(done);}).catch(e=>{const box=f.querySelector('#form-error');if(f.isConnected&&box){box.innerHTML='<div class="error">'+esc(errorText(e))+'</div>';box.scrollIntoView({block:'nearest'});}else toast(errorText(e));}).finally(()=>{if(b.isConnected){b.disabled=false;b.textContent=label;}});}
function inventoryDetail(code){const g=stockGroups().find(x=>x.code===code),s=stocks[code];if(!g)return;sheet(stockName(code)+' · '+ticker(code),'<div class="big-detail qp-big"><span>'+fmt(g.qty)+'<i>股</i></span><span><i>均價</i>'+fmt(Math.round(g.cost/g.qty*100)/100)+'</span><span class="hint" style="display:block">目前可賣股數 · 平均成本</span></div><dl class="definition"><div><dt>剩餘成本</dt><dd>'+money(g.cost)+'</dd></div><div><dt>'+(s?.price!=null?'市值':'估值（缺報價，以成本計）')+'</dt><dd>'+money(holdingValue(g))+'</dd></div><div><dt>持股比例（佔股票市值）</dt><dd>'+ratio(g.share)+'</dd></div><div><dt>佔總資產</dt><dd>'+ratio(totals().total>0?holdingValue(g)/totals().total:null)+'</dd></div>'+(leveraged(code)?'<div><dt>等值 0050（正2 × 2）</dt><dd>'+money(2*holdingValue(g))+'</dd></div>':'')+'<div><dt>帳本最新報價</dt><dd>'+(s?.price!=null?fmt(s.price):'尚無報價')+'</dd></div><div><dt>報價時間</dt><dd>'+esc(s?.quoteTime?stamp(s.quoteTime):'尚無報價')+'</dd></div></dl><h3 class="mini-heading">各筆買進 · 依買價高到低</h3>'+g.lots.slice().sort(byPrice(l=>l.cost,l=>l.qty)).map(l=>{const p=s?.price!=null?l.qty*s.price-l.basis:null,tx=l.buyTx||l.source;return '<'+(tx?'button type="button" data-trade="'+esc(tx)+'"':'div')+' class="lot"><span><b class="qp">'+fmt(l.qty)+' 股 × '+fmt(l.cost)+'</b><small>'+esc(slash(l.date))+' · '+esc(accountName(l.account))+(l.borrowed?' · 借出 '+fmt(l.borrowed)+' 股':'')+(l.adjusted?' · 已成本交換':'')+'</small></span>'+(p!=null?'<span class="trade-end"><b class="'+tone(p)+'">'+signed(Math.round(p))+'</b><small>未實現</small></span>':'')+'</'+(tx?'button':'div')+'>';}).join('')
 +exchangeList(code)+'<div class="sheet-actions"><button class="secondary buy-text" data-new="buy" data-code="'+esc(code)+'">再買進</button><button class="primary sell" data-new="sell" data-code="'+esc(code)+'">記一筆賣出</button></div><div class="sheet-actions" style="margin-top:10px"><button class="secondary" data-new="sell" data-borrow="sell" data-code="'+esc(code)+'">借券賣出</button><button class="secondary" data-exchange="'+esc(code)+'">成本交換</button></div>');}
function exchangeList(code){const list=selected(state.exchanges).filter(x=>x.code===code);return list.length?'<h3 class="mini-heading">成本交換</h3>'+list.map(x=>'<div class="lot"><span><b class="qp">'+fmt(x.shares)+' 股 '+fmt(x.originalPrice)+' → '+fmt(x.finalPrice)+'</b><small>'+esc(slash(x.date))+'</small><small>外部成本 '+fmt(x.externalPrice)+(x.redistributed?' · 其他批次調降 '+fmt(x.redistributed):'')+(x.label?' · '+esc(x.label):'')+'</small></span>'+(x.deletable?'<button class="link" data-delete-exchange="'+esc(x.id)+'">撤銷</button>':'<small>已賣出或借出，不能撤銷</small>')+'</div>').join(''):'';}
// A's 庫存成本交換: a full, unsold lot takes an outside cost; other full lots of the same stock can give up cost per share to it.
function exchangeSheet(code,keep={}){
 const lots=selected(state.lots).filter(l=>l.code===code&&l.exchangeable);
 if(!lots.length)return toast('這檔股票沒有完整未賣出、未借出的庫存批次，不能做成本交換。');
 const source=lots.find(l=>l.buyTx===keep.source)||lots[0],targets=lots.filter(l=>l.buyTx!==source.buyTx&&l.account===source.account);
 sheet('成本交換 · '+stockName(code),'<form id="exchange-form" data-code="'+esc(code)+'"><div id="form-error" role="alert"></div><p class="hint">只能選完整未賣出、未借出的買進批次。和 A 版一樣，換入批次改用外部成本；可再從同帳戶其他批次調降每股成本，調降的金額加回換入批次。</p>'
 +'<div class="form-field"><label for="x-source">換入批次</label><select id="x-source" name="source">'+lots.map(l=>'<option value="'+esc(l.buyTx)+'" '+(l===source?'selected':'')+'>'+esc(slash(l.date)+' · '+fmt(l.original)+' 股 @ '+fmt(l.cost)+' · '+accountName(l.account))+'</option>').join('')+'</select></div>'
 +'<div class="form-pair"><div class="form-field"><label for="x-price">外部庫存成本（每股）</label><input id="x-price" name="externalPrice" type="number" inputmode="decimal" min="0.01" step="0.01" value="'+esc(keep.externalPrice||'')+'" required></div><div class="form-field"><label for="x-date">交換日期</label><input id="x-date" name="date" type="date" min="'+esc(source.date)+'" max="'+today()+'" value="'+esc(keep.date||today())+'" required></div></div>'
 +'<div class="form-field"><label for="x-label">外部帳戶 <small>選填</small></label><input id="x-label" name="label" value="'+esc(keep.label||'')+'" placeholder="例如：另一家券商"></div>'
 +(targets.length?'<fieldset class="lots"><legend>同時調降其他批次（選填）</legend>'+targets.map(l=>'<label class="lot"><input type="checkbox" name="target" value="'+esc(l.buyTx)+'"><span><b class="qp">'+fmt(l.original)+' 股 × '+fmt(l.cost)+'</b><small>'+esc(short(l.date))+' · 每股調降</small></span><input class="reduce" name="reduce-'+esc(l.buyTx)+'" type="number" inputmode="decimal" min="0" step="0.01" aria-label="每股調降金額" style="width:90px"></label>').join('')+'</fieldset>':'')
 +'<div class="form-preview"><span>換入批次調整後成本</span><b id="exchange-preview">—</b></div><p class="hint" id="exchange-detail"></p><div class="sticky-submit"><button class="primary wide" type="submit">儲存成本交換</button></div></form>');
 updateExchangePreview();
}
function exchangeFields(f){const e=f.elements;return {source:e.source.value,externalPrice:e.externalPrice.value,date:e.date.value,label:e.label.value,targets:Array.from(f.querySelectorAll('[name="target"]:checked')).map(x=>({id:x.value,reduction:f.elements['reduce-'+x.value].value}))};}
function updateExchangePreview(){const f=$('#exchange-form');if(!f)return;const out=$('#exchange-preview'),detail=$('#exchange-detail');
 try{const p=client.exchangePreview(exchangeFields(f));out.textContent=fmt(p.sourceCurrentPrice)+' → '+fmt(p.sourceFinalPrice);detail.textContent='外部換入差額 '+signed(p.externalSwapCostDelta)+(p.redistributedAmount?'；其他批次調降合計 '+fmt(p.redistributedAmount)+'，加回換入批次':'')+'。';}
 catch(e){out.textContent='—';detail.textContent=f.elements.externalPrice.value?errorText(e):'';}}
function securitySheet(back=null,id=''){returnForm=back;const x=id?stocks[id]:null,opt=(v,n,cur)=>'<option value="'+v+'" '+(cur===v?'selected':'')+'>'+n+'</option>';sheet(x?'編輯股票':'新增股票','<form id="security-form" data-edit-id="'+esc(id)+'"><div id="form-error" role="alert"></div><div class="form-pair"><div class="form-field"><label for="s-symbol">股票代號</label><input id="s-symbol" name="symbol" autocomplete="off" autocapitalize="characters" placeholder="2330" value="'+esc(x?.symbol||'')+'" required></div><div class="form-field"><label for="s-market">市場</label><select id="s-market" name="market">'+opt('TW','上市',x?.market||'TW')+opt('TWO','上櫃',x?.market)+opt('US','美股',x?.market)+'</select></div></div><div class="form-field"><label for="s-name">名稱</label><input id="s-name" name="name" placeholder="台積電" value="'+esc(x?.name||'')+'"></div><div class="form-pair"><div class="form-field"><label for="s-yahoo">Yahoo 代號 <small>選填</small></label><input id="s-yahoo" name="yahooSymbol" autocomplete="off" placeholder="留白自動帶入" value="'+esc(x?.yahooSymbol||'')+'"></div><div class="form-field"><label for="s-type">類型 <small>決定交易稅率</small></label><select id="s-type" name="assetType">'+(x?'':opt('','自動判斷',''))+opt('STOCK','股票',x?.assetType)+opt('ETF','ETF',x?.assetType)+'</select></div></div>'+(x?'':'<p class="hint">和 A 版相同：自動判斷時，代號 00 開頭或名稱含 ETF 會標成 ETF。</p>')+'<div class="sticky-submit"><button class="primary wide" type="submit">'+(x?'儲存股票':'新增股票')+'</button></div></form>'+(x&&!x.used?'<button class="danger-link" data-delete-security="'+esc(id)+'">刪除這檔股票</button>':x?'<p class="hint">這檔股票已有交易或轉戶紀錄，不能刪除。</p>':''));}
function stockListSheet(){const list=Object.entries(stocks).sort((a,b)=>a[1].symbol.localeCompare(b[1].symbol));sheet('股票清單','<div class="list">'+list.map(([k,s])=>'<button class="menu-row" data-edit-security="'+esc(k)+'"><span><strong>'+esc(s.symbol+' '+s.name)+'</strong><small>'+esc((s.assetType==='ETF'?'ETF':'股票')+' · '+({TW:'上市',TWO:'上櫃',US:'美股'}[s.market]||s.market)+(s.price!=null?' · 報價 '+fmt(s.price):''))+'</small></span>'+icon('arrow')+'</button>').join('')+'</div><button class="primary wide" style="margin-top:16px" data-new-security>新增股票</button>');}
async function submitForm(f,op,done){if(!f.reportValidity())return;const b=f.querySelector('[type="submit"]'),label=b.textContent,who=client.user?.uid;b.disabled=true;b.textContent='正在儲存…';f.querySelector('#form-error').innerHTML='';
 try{const next=await client.commit(op);if(client.user?.uid!==who)return;setState(next);if(f.isConnected)closeSheet(false);render();done(next);}
 catch(e){const box=f.querySelector('#form-error');if(f.isConnected&&box){box.innerHTML='<div class="error">'+esc(errorText(e))+'</div>';box.scrollIntoView({block:'nearest'});}else toast(errorText(e));}
 finally{if(b.isConnected){b.disabled=false;b.textContent=label;}}}

function reconReview(key){const l=state.reconciliation.find(x=>x.key===key);if(!l)return;const accept=['FEE_TAX_DIFF','AMOUNT_DIFF'].includes(l.matchStatus)&&l.brokerExecutionId&&!l.brokerAcceptedAt;sheet('檢查對帳差異','<p class="notice">'+esc(stockName(l.securityId))+' · '+esc(slash(l.tradeDate))+' · '+esc(accountName(l.brokerAccountId))+'</p>'+reconSides(l,v=>v==null?'—':fmt(v))+'<dl class="definition"><div><dt>帳本淨額</dt><dd>'+(l.appNetAmount==null?'—':money(l.appNetAmount))+'</dd></div><div><dt>券商淨額</dt><dd>'+(l.brokerNetAmount==null?'—':money(l.brokerNetAmount))+'</dd></div>'+'<div><dt>手續費差異</dt><dd>'+money(l.diffFee)+'</dd></div><div><dt>交易稅差異</dt><dd>'+money(l.diffTax)+'</dd></div></dl>'+reconRows(l)+(accept?'<p class="hint">採用會寫入原本的對帳接受紀錄，成本、現金及報表依原本規則重新計算。</p><div class="sheet-actions"><button class="secondary" data-close>先保留</button><button class="primary" data-accept-recon="'+esc(key)+'">採用券商金額</button></div>':'')+reconFix(l));}
// The fills behind a link: broker rows by order number, ledger rows by trade; shown so share mismatches can be traced.
function reconRows(l){const b=l.brokerRows||[],a=l.appRows||[];if(l.settled||(b.length<2&&a.length<2&&l.matchStatus!=='PARTIAL_MATCHED'))return '';const row=(t,r)=>'<li><b class="qp">'+fmt(r.shares)+' 股 × '+fmt(r.price)+'</b> '+t+' · 淨額 '+fmt(r.netAmount)+'</li>';
 return '<p class="hint" style="margin-top:12px"><b>券商成交</b></p><ul class="hint recon-rows">'+(b.length?b.map(r=>row('委託書號 '+esc(r.orderNo||'—'),r)).join(''):'<li>沒有</li>')+'</ul><p class="hint"><b>帳本交易</b></p><ul class="hint recon-rows">'+(a.length?a.map(r=>row(r.borrow?'借券賣出':'帳本',r)).join(''):'<li>沒有</li>')+'</ul>';}
// Ways to settle a difference in B: record the missing trade from the broker row, or open the ledger trade to fix it.
function reconFix(l){const ids=String(l.appTransactionId||'').split(',').filter(Boolean);
 if(l.matchStatus==='MISSING_IN_APP')return '<p class="hint">帳本缺少這筆券商成交：'+(l.side==='SELL'?'賣出':'買進')+' '+fmt(l.allocatedShares)+' 股 × '+fmt(l.price)+'。</p><button class="primary wide" data-recon-fill="'+esc(l.key)+'">依券商紀錄補記到帳本</button>';
 if(l.duplicates?.length&&!l.settled)return '<p class="hint">券商端多了一份重複匯入的紀錄（'+l.duplicates.map(d=>'委託書號 '+esc(d.orderNo)).join('、')+'），所以股數變成兩倍。</p><button class="primary wide" data-remove-dupes>移除全部 '+issues().flatMap(x=>x.duplicates||[]).length+' 筆重複的券商紀錄</button>';
 if(!ids.length||l.settled)return '';
 return '<p class="hint">'+(l.matchStatus==='MISSING_IN_BROKER'?'券商紀錄裡沒有這筆帳本交易；確認是否記錯，或等匯入當天的券商 CSV。':l.matchStatus==='PARTIAL_MATCHED'?'股數和券商不一致，請檢查帳本這筆的股數。':'可以直接修改帳本這筆的金額。')+'</p>'+ids.map(id=>'<button class="secondary wide" style="margin-top:8px" data-trade="'+esc(id)+'">查看帳本這筆交易'+(ids.length>1?'（'+esc(short(state.trades.find(t=>t.id===id)?.date||''))+'）':'')+'</button>').join('');}
function rebuy(id){const r=state.rebuy.find(x=>x.id===id);if(!r)return;sheet('買回計畫','<p class="notice">'+esc(stockName(r.code))+' · '+esc(ticker(r.code))+' · 還有 '+fmt(r.qty)+' 股待買回</p><dl class="definition"><div><dt>原賣出日</dt><dd>'+esc(slash(r.date))+'</dd></div><div><dt>券商帳戶</dt><dd>'+esc(accountName(r.account))+'</dd></div><div><dt>原賣價</dt><dd>'+fmt(r.price)+'</dd></div><div><dt>買回參考價</dt><dd>'+fmt(r.target)+'</dd></div>'+(r.sold&&r.sold>r.qty?'<div><dt>已買回</dt><dd>'+fmt(r.sold-r.qty)+' / '+fmt(r.sold)+' 股</dd></div>':'')+'</dl><div class="rebuy-actions"><button class="primary wide buy" data-rebuy-buy="'+esc(r.id)+'">記錄買回</button><button class="secondary wide" data-rebuy-close="'+esc(r.id)+'">不買回了，手動結案</button></div>');}
function rebuyCloseSheet(id){const r=state.rebuy.find(x=>x.id===id);if(!r)return;sheet('手動結案','<p class="notice">確認結案 '+esc(slash(r.date))+' 賣出的 '+esc(stockName(r.code))+' 買回計畫？剩下的 '+fmt(r.qty)+' 股不再列入待買回。</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-rebuy-close="'+esc(r.id)+'">確認結案</button></div>');}
const CASH_TYPES=[['deposit','入金'],['withdraw','出金'],['dividend','股息'],['interest','利息']];
function cashForm(type='deposit',id='',keep={}){
 if(needAccounts())return;
 const old=id?state.trades.find(x=>x.id===id&&x.cash):null;type=old?.type||type;
 const acc=old?.account||keep.account||(state.account==='all'?accounts.find(a=>a.id!=='all').id:state.account);
 sheet(old?'編輯'+CASH_NAMES[type]:'記一筆'+CASH_NAMES[type],'<form id="cash-form" data-edit-id="'+esc(id)+'"><div id="form-error" role="alert"></div><div class="tabs type-tabs">'+CASH_TYPES.map(([v,n])=>'<button type="button" class="'+(type===v?'active':'')+'" data-cash-type="'+v+'" aria-pressed="'+(type===v)+'" '+(old?'disabled':'')+'>'+n+'</button>').join('')+'</div><input type="hidden" name="cashType" value="'+type+'">'
 +'<div class="form-field"><label for="c-account">券商帳戶</label><select id="c-account" name="account">'+accounts.filter(a=>a.id!=='all').map(a=>'<option value="'+esc(a.id)+'" '+(acc===a.id?'selected':'')+'>'+esc(a.full)+'</option>').join('')+'</select><p class="avail" id="cash-availability"></p></div>'
 +'<div class="form-pair"><div class="form-field"><label for="c-date">日期</label><input id="c-date" name="date" type="date" max="'+today()+'" value="'+esc(old?.date||keep.date||today())+'" required></div><div class="form-field"><label for="c-amount">金額</label><input id="c-amount" name="amount" type="number" inputmode="decimal" min="1" step="1" value="'+esc(old?Math.abs(old.net):keep.amount||'')+'" required></div></div>'
 +'<div class="form-field"><label for="c-note">備註 <small>選填</small></label><textarea id="c-note" name="note">'+esc(old?.note||keep.note||'')+'</textarea></div>'
 +(['deposit','withdraw'].includes(type)?'<p class="hint">入金、出金會一併記錄當天 0050 價格，作為績效比較基準，和 A 版相同。</p>':'')
 +'<p class="hint">會存入 A、B 共用的正式帳本。</p><div class="sticky-submit"><button class="primary wide" type="submit">儲存'+CASH_NAMES[type]+'</button></div></form>');
 updateCashHint();
}
function updateCashHint(){const f=$('#cash-form');if(!f)return;const box=$('#cash-availability');if(box)box.textContent='此帳戶現金 '+money(state.cash[f.elements.account.value]||0);}
function cashSnapshot(f){const e=f.elements;return {account:e.account.value,date:e.date.value,amount:e.amount.value,note:e.note.value};}
async function submitCash(f){if(!f.reportValidity())return;const b=f.querySelector('[type="submit"]'),label=b.textContent,who=client.user?.uid,d=Object.fromEntries(new FormData(f));b.disabled=true;b.textContent='正在儲存…';f.querySelector('#form-error').innerHTML='';
 try{
  const old=state.trades.find(t=>t.id===f.dataset.editId);
  let benchmark=null;
  // Same as A: deposits and withdrawals capture that day's 0050 price; reuse the old one when date and account did not change.
  if(['deposit','withdraw'].includes(d.cashType)&&(!old||old.date!==d.date||old.account!==d.account)&&state.defaultCode){b.textContent='正在查 0050 基準價…';benchmark=await benchmarkFor(stocks[state.defaultCode],state.defaultCode,d.date);b.textContent='正在儲存…';}
  const next=await client.commit({kind:'upsertCash',id:f.dataset.editId,fields:d,benchmark});
  if(client.user?.uid!==who)return;setState(next);if(f.isConnected)closeSheet(false);render();toast(CASH_NAMES[d.cashType]+'已儲存'+(benchmark||!['deposit','withdraw'].includes(d.cashType)||old?'':'（0050 基準價暫時查不到，A 版可之後補上）'));
 }catch(e){const box=f.querySelector('#form-error');if(f.isConnected&&box){box.innerHTML='<div class="error">'+esc(errorText(e))+'</div>';box.scrollIntoView({block:'nearest'});}else toast(errorText(e));}
 finally{if(b.isConnected){b.disabled=false;b.textContent=label;}}}
// 餘額校準: type the broker's real cash balance; B records the gap as one deposit or withdrawal dated today.
function calibrateForm(){
 if(needAccounts())return;
 const acc=state.account==='all'?accounts.find(a=>a.id!=='all').id:state.account;
 sheet('校準餘額','<form id="calibrate-form"><div id="form-error" role="alert"></div><p class="hint">輸入券商帳戶目前的實際現金餘額，B 版會把差額記成今天的一筆「餘額校準」入金或出金，不改動任何既有交易。之後想撤銷，在交易紀錄刪掉這一筆即可。</p>'
 +'<div class="form-field"><label for="k-account">券商帳戶</label><select id="k-account" name="account">'+accounts.filter(a=>a.id!=='all').map(a=>'<option value="'+esc(a.id)+'" '+(acc===a.id?'selected':'')+'>'+esc(a.full)+'</option>').join('')+'</select></div>'
 +'<div class="form-field"><label for="k-actual">券商實際餘額</label><input id="k-actual" name="actual" type="number" inputmode="decimal" min="0" step="any" required></div>'
 +'<dl class="definition" id="calibrate-preview"></dl>'
 +'<div class="sticky-submit"><button class="primary wide" type="submit">校準</button></div></form>');
 updateCalibratePreview();
}
function updateCalibratePreview(){
 const f=$('#calibrate-form'),box=$('#calibrate-preview');if(!f||!box)return;
 const ledger=Math.round((state.cash[f.elements.account.value]||0)*100)/100,raw=f.elements.actual.value,actual=Number(raw),diff=Math.round((actual-ledger)*100)/100;
 const result=raw===''||!Number.isFinite(actual)?'—':Math.abs(diff)<1?'已一致，不需要校準':(diff>0?'記一筆入金 ':'記一筆出金 ')+money(Math.abs(diff));
 box.innerHTML='<div><dt>帳本現金</dt><dd>'+money(ledger)+'</dd></div><div><dt>校準後</dt><dd>'+esc(result)+'</dd></div>';
}
async function submitCalibrate(f){if(!f.reportValidity())return;const b=f.querySelector('[type="submit"]'),label=b.textContent,who=client.user?.uid,d=Object.fromEntries(new FormData(f));b.disabled=true;f.querySelector('#form-error').innerHTML='';
 try{
  let benchmark=null;
  if(state.defaultCode){b.textContent='正在查 0050 基準價…';benchmark=await benchmarkFor(stocks[state.defaultCode],state.defaultCode,today());}
  b.textContent='正在儲存…';
  const next=await client.commit({kind:'calibrateCash',fields:d,benchmark});
  if(client.user?.uid!==who)return;setState(next);if(f.isConnected)closeSheet(false);render();toast('已校準，'+accountName(d.account)+' 現金 '+money(state.cash[d.account]||0));
 }catch(e){const box=f.querySelector('#form-error');if(f.isConnected&&box){box.innerHTML='<div class="error">'+esc(errorText(e))+'</div>';box.scrollIntoView({block:'nearest'});}else toast(errorText(e));}
 finally{if(b.isConnected){b.disabled=false;b.textContent=label;}}}
let quotesBusy=false;
async function refreshQuotes(button){
 if(quotesBusy)return;
 const codes=[...new Set(state.lots.map(l=>l.code))].filter(c=>stocks[c]);
 if(!codes.length)return toast('目前沒有持股可更新報價。');
 quotesBusy=true;document.querySelectorAll('[data-refresh-quotes]').forEach(x=>{x.disabled=true;x.lastChild.textContent='正在抓報價…';});
 try{
  const results=await Promise.all(codes.map(code=>fetchQuote(stocks[code]).then(q=>({ok:true,quote:{securityId:code,...q}}),e=>({ok:false,symbol:stocks[code].symbol,error:e.message}))));
  const quotes=results.filter(r=>r.ok).map(r=>r.quote),failed=results.filter(r=>!r.ok);
  if(!quotes.length)throw new Error('報價抓取失敗：'+(failed[0]?failed[0].symbol+' '+failed[0].error:'沒有回應'));
  setState(await client.commit({kind:'updateQuotes',quotes}));render();
  toast('已更新 '+quotes.length+' 檔報價'+(failed.length?'，'+failed.map(f=>f.symbol).join('、')+' 失敗':''));
 }finally{quotesBusy=false;document.querySelectorAll('[data-refresh-quotes]').forEach(x=>{x.disabled=false;x.lastChild.textContent='更新報價';});}
}


function report(){const t=totals();sheet('資產摘要','<div class="summary-strip"><div><small>總資產'+(t.missing?'估值':'')+'</small><b>'+fmt(t.total)+'</b></div><div><small>帳上現金</small><b>'+fmt(t.cash)+'</b></div></div><dl class="definition"><div><dt>庫存'+(t.missing?'估值':'市值')+'</dt><dd>'+money(t.value)+'</dd></div><div><dt>已報價庫存損益</dt><dd>'+money(t.pnl)+'</dd></div><div><dt>0050 類市值</dt><dd>'+money(t.base)+'</dd></div><div><dt>正2 類市值</dt><dd>'+money(t.lev)+'</dd></div><div><dt>正2 類曝險（× 2）</dt><dd>'+money(2*t.lev)+'</dd></div><div><dt>總曝險</dt><dd>'+money(t.exposed)+'</dd></div><div><dt>曝險比例</dt><dd>'+ratio(t.exposure)+'</dd></div><div><dt>曝險組成</dt><dd>'+exposureMix(t)+'</dd></div></dl><p class="hint">曝險比例 =（0050 類市值 + 正2 類市值 × 2）÷ 總資產。超過 100% 代表用正2 放大了曝險。</p>'+(t.missing?'<p class="hint">缺報價的庫存暫用成本估算，不計入未實現損益。</p>':'')+'<a class="link" href="https://jackstock-ed2d2.web.app/#/app/reports" target="_blank" rel="noopener">A 版完整報表'+icon('arrow')+'</a>');}


// Phase 5: A's 報表頁, exports and backups. The numbers come from A's report functions (legacy-engine.js); B only lays them out.
const REPORT_TABS=[['overview','總覽'],['benchmark','0050 基準'],['pnl','損益'],['risk','庫存風險'],['cashflow','現金流'],['quality','交易品質']];
const pctv=v=>(Number(v)*100).toFixed(1)+'%';
function lineChart(rows,keys){
 const pts=rows.filter(r=>keys.some(k=>Number.isFinite(Number(r[k.key]))));if(pts.length<2)return '<div class="empty">資料點不足，暫不畫圖</div>';
 const vals=pts.flatMap(r=>keys.map(k=>Number(r[k.key])||0)),min=Math.min(...vals),max=Math.max(...vals),span=max-min||1,w=320,h=140;
 const x=i=>(i/(pts.length-1)*w).toFixed(1),y=v=>(h-6-((Number(v)||0)-min)/span*(h-12)).toFixed(1);
 return '<figure class="chart"><svg viewBox="0 0 '+w+' '+h+'" preserveAspectRatio="none" role="img" aria-label="'+esc(keys.map(k=>k.label).join('、'))+'">'+keys.map(k=>'<polyline fill="none" stroke="'+k.color+'" stroke-width="2" vector-effect="non-scaling-stroke" points="'+pts.map((r,i)=>x(i)+','+y(r[k.key])).join(' ')+'"/>').join('')+'</svg><figcaption>'+keys.map(k=>'<span><i style="background:'+k.color+'"></i>'+esc(k.label)+'</span>').join('')+'<span class="hint">'+esc(pts[0].fullDate||pts[0].date)+' – '+esc(pts.at(-1).fullDate||pts.at(-1).date)+'</span></figcaption></figure>';
}
function bars(rows){if(!rows.length)return '<div class="empty">這段期間沒有已實現損益</div>';const top=Math.max(...rows.map(r=>Math.abs(r.net)),1);return '<div class="bars">'+rows.map(r=>'<div class="bar"><span>'+esc(r.period.length>7?short(r.period):r.period)+'</span><i class="'+(r.net<0?'neg':'')+'" style="width:'+Math.max(2,Math.abs(r.net)/top*100).toFixed(1)+'%"></i><b class="'+tone(r.net)+'">'+signed(Math.round(r.net))+'</b></div>').join('')+'</div>';}
function defs(rows){return '<dl class="definition">'+rows.map(([k,v])=>'<div><dt>'+k+'</dt><dd>'+v+'</dd></div>').join('')+'</dl>';}
function strip(a,b){return '<div class="summary-strip report-strip"><div><small>'+a[0]+'</small><b class="'+(a[2]||'')+'">'+a[1]+'</b></div><div><small>'+b[0]+'</small><b class="'+(b[2]||'')+'">'+b[1]+'</b></div></div>';}
function quoteSourceLabel(s){const t=String(s||'');if(t.startsWith('YAHOO'))return 'Yahoo';if(t.startsWith('TWSE'))return 'TWSE';if(t.startsWith('FINMIND'))return 'FinMind';return t||'市場報價';}
function formatCostDiff(diff,rate){
 if(diff==null)return '—';
 if(Math.abs(diff)<0.005)return '相同';
 const pctText=rate!=null?'（'+(diff<0?'省 ':'貴 ')+(Math.abs(rate)*100).toFixed(1)+'%）':'';
 return '<span class="'+(diff<0?'up':'down')+'">'+(diff<0?'低 ':'高 ')+fmt2(Math.abs(diff))+' 元'+pctText+'</span>';
}
function savedQuotesFallbackMap(){
 const out={};
 for(const [id,s] of Object.entries(stocks||{})){
  if(Number(s?.price)>0)out[id]={price:Number(s.price),source:s.quoteSource||'',sourceDate:s.sourceDate||'',quoteTime:s.quoteTime||''};
 }
 return out;
}
function reportScopeKey(benchmark){
 const ids=benchmarkQuoteTargetIds(benchmark,stocks);
 return (state?.portfolioId||'')+'|'+(state?.account||'all')+'|'+ids.join(',');
}
function ensureReportLiveQuotes(benchmark){
 if(!benchmark||!client?.user||!state)return;
 const scopeKey=reportScopeKey(benchmark);
 if(!scopeKey)return;
 const age=liveQuotesMeta.fetchedAt?Date.now()-Date.parse(liveQuotesMeta.fetchedAt):Infinity;
 if(liveQuotesMeta.scopeKey===scopeKey&&(liveQuotesMeta.status==='loading'||(liveQuotesMeta.status==='ready'&&age<60000)))return;
 if(liveQuotesMeta.scopeKey===scopeKey&&liveQuotesMeta.status==='error'&&age<15000)return;
 fetchReportLiveQuotes(benchmark,{scopeKey});
}
async function fetchReportLiveQuotes(benchmark,{force=false,scopeKey=''}={}){
 if(!benchmark||!client?.user||!state)return;
 const ids=benchmarkQuoteTargetIds(benchmark,stocks),nextScope=scopeKey||reportScopeKey(benchmark);
 if(!ids.length)return;
 const ticket=++liveFetchToken,whoUid=client.user.uid,pid=state.portfolioId;
 liveQuotesMeta={...liveQuotesMeta,status:'loading',error:'',failedSymbols:[],scopeKey:nextScope};
 if(force&&page==='reports'&&(reportTab==='benchmark'||reportTab==='overview'))render();
 const results=await Promise.all(ids.map(async id=>{
  const stock=stocks[id];
  try{const q=await fetchQuote(stock);return {ok:true,id,quote:{...q,securityId:id,yahooSymbol:q.yahooSymbol||stock?.yahooSymbol||''}};}
  catch(error){return {ok:false,id,symbol:stock?.symbol||id,error:error.message};}
 }));
 if(ticket!==liveFetchToken||client?.user?.uid!==whoUid||state?.portfolioId!==pid)return;
 const nextQuotes={...liveQuotes},failed=[];
 let updatedCount=0;
 for(const res of results){
  if(res.ok){nextQuotes[res.id]=res.quote;updatedCount++;}
  else failed.push(res.symbol);
 }
 liveQuotes=nextQuotes;
 liveQuotesMeta={
  status:updatedCount?'ready':'error',
  fetchedAt:new Date().toISOString(),
  updatedCount,
  failedSymbols:failed,
  error:updatedCount?'':'即時報價抓取失敗，改以帳本基準價顯示',
  scopeKey:nextScope
 };
 if(page==='reports'&&(reportTab==='benchmark'||reportTab==='overview'))render();
}
async function saveReportLiveQuotes(button){
 if(liveSaveBusy)return;
 const r=client.report(state.account);
 if(r.empty)return toast(r.empty);
 const ids=benchmarkQuoteTargetIds(r.model.benchmark,stocks);
 if(!ids.length)return toast('找不到可更新的基準與持股標的');
 liveSaveBusy=true;
 if(button){button.disabled=true;button.textContent='正在抓取並存檔…';}
 try{
  const results=await Promise.all(ids.map(async id=>{
   const stock=stocks[id];
   try{const q=await fetchQuote(stock);return {ok:true,id,quote:{securityId:id,...q}};}
   catch(error){return {ok:false,symbol:stock?.symbol||id,error:error.message};}
  }));
  const ok=results.filter(x=>x.ok),failed=results.filter(x=>!x.ok);
  if(!ok.length)throw new Error('即時報價抓取失敗：'+(failed[0]?failed[0].symbol+' '+failed[0].error:'沒有回應'));
  const nextQuotes={...liveQuotes};
  for(const item of ok)nextQuotes[item.id]=item.quote;
  liveQuotes=nextQuotes;
  liveQuotesMeta={status:'ready',fetchedAt:new Date().toISOString(),updatedCount:ok.length,failedSymbols:failed.map(f=>f.symbol),error:'',scopeKey:reportScopeKey(r.model.benchmark)};
  setState(await client.commit({kind:'updateQuotes',quotes:ok.map(item=>item.quote)}));
  render();
  toast('已將 '+ok.length+' 檔即時報價存回帳本'+(failed.length?'，'+failed.map(f=>f.symbol).join('、')+' 失敗':''));
 }finally{
  liveSaveBusy=false;
  if(button?.isConnected){button.disabled=false;button.textContent='更新報價並存檔';}
 }
}
function benchmarkStrip(b){
 if(!b?.reportPrice)return '<div class="notice">需要 0050 收盤價或成交價，才能換算等值股數。請先更新報價。</div>';
 const activeAvg=b.activeAverageCost!=null?fmt2(b.activeAverageCost):'—';
 const passiveAvg=b.passiveAverageCost!=null?fmt2(b.passiveAverageCost):'—';
 const costTone=b.averageCostDiff==null||Math.abs(b.averageCostDiff)<0.005?'':b.averageCostDiff<0?'up':'down';
 return strip(['操作等值股數',fmt(Math.round(b.operationEquivalentShares*100)/100)],['不操作基準股數',fmt(Math.round(b.passiveShares*100)/100)])
 +'<div class="summary-strip report-strip cost-strip"><div><small>我操作平均成本</small><b class="'+costTone+'">'+activeAvg+'</b></div><div><small>不操作平均成本</small><b>'+passiveAvg+'</b></div></div>'
 +defs([
  ['平均成本差',formatCostDiff(b.averageCostDiff,b.averageCostDiffRate)],
  ['等值／0050 基準比',b.benchmarkRatio==null?'—':b.benchmarkRatio.toFixed(2)+'×'],
  ['超額股數','<span class="'+tone(b.excessShares)+'">'+signed(Math.round(b.excessShares*100)/100)+'</span>'],
  ['超額等值','<span class="'+tone(b.excessValue)+'">'+signed(Math.round(b.excessValue))+'</span>']
 ])
 +(b.netContribution<=0&&b.passiveShares>0?'<p class="hint" style="margin:-6px 0 12px">累計出金已大於或等於入金，平均成本以 — 表示。</p>':'');
}
function renderLiveBar(liveB){
 if(!liveB)return '';
 const busy=liveQuotesMeta.status==='loading',isLive=!!liveB.isLiveComparison;
 const dotClass=busy?'busy':isLive?'on':'';
 const badge=busy?'抓取即時報價中…':isLive?'即時比對':'帳本基準價';
 const sourceText=liveB.isLiveComparison?quoteSourceLabel(liveB.reportPriceSource):liveB.reportPriceSource;
 const timeText=liveB.liveQuoteTime?stamp(liveB.liveQuoteTime):(liveQuotesMeta.fetchedAt?stamp(liveQuotesMeta.fetchedAt):'');
 const warn=liveQuotesMeta.failedSymbols?.length?'部分失敗（'+liveQuotesMeta.failedSymbols.join('、')+'）':liveQuotesMeta.error||'';
 return '<section class="live-bar" aria-label="即時比對狀態">'
 +'<div class="live-head"><span class="live-status"><i class="live-dot '+dotClass+'" aria-hidden="true"></i>'+esc(badge)+'</span>'
 +(timeText?'<small class="quiet">'+esc(timeText)+'</small>':'')+'</div>'
 +'<p class="live-price">'+(liveB.reportPrice?esc(liveB.symbol||'0050')+' 目前 <b>'+fmt2(liveB.reportPrice)+'</b> · '+esc(sourceText):'尚無 0050 基準價')
 +(isLive?' · 僅即時試算，不會自動寫入帳本':'')+'</p>'
 +(warn?'<p class="hint" style="color:var(--amber);margin-top:4px">'+esc(warn)+'</p>':'')
 +'<div class="live-actions"><button type="button" class="secondary" data-live-benchmark-refresh'+(busy?' disabled':'')+'>'+(busy?'抓取中…':'重新即時比對')+'</button>'
 +'<button type="button" class="primary" data-live-benchmark-save'+(liveSaveBusy?' disabled':'')+'>'+(liveSaveBusy?'正在抓取並存檔…':'更新報價並存檔')+'</button></div>'
 +'</section>';
}
const SIM_PRESETS=[-30,-20,-10,0,10,20,30];
function simHeadline(sim){
 const p=Math.round(sim.changePct);
 const delta=p===0?'目前現價（0%）':(p>0?'0050 漲 +'+p+'%':'0050 跌 −'+Math.abs(p)+'%');
 return {delta,priceText:'模擬價 '+fmt2(sim.simulatedPrice)+' 元',deltaTone:p>0?'up':p<0?'down':''};
}
function formatBreakeven(sim){
 if(!(sim.basePrice>0)||!(sim.passiveShares>0))return '—';
 if(sim.breakeven){
  const pctNum=sim.breakeven.changePct;
  if(Math.abs(pctNum)<0.05)return '目前現價即打平（約 '+fmt2(sim.breakeven.price)+' 元）';
  const dir=pctNum>0?'漲 +':'跌 −';
  const who=sim.breakeven.slope>0?'（高於此價我操作領先）':'（低於此價我操作領先）';
  return '0050 '+dir+Math.abs(pctNum).toFixed(1)+'%（約 '+fmt2(sim.breakeven.price)+' 元）'+who;
 }
 if(Math.abs(sim.diffValue)<1)return '兩者幾乎打平';
 return sim.diffValue>0?'在此試算區間內，我操作持續領先':'在此試算區間內，不操作持續領先';
}
function renderBenchmarkSimOutput(sim){
 const leadClass=Math.abs(sim.diffValue)<1?'':sim.diffValue>0?'lead-active':'lead-passive';
 const leadLabel=Math.abs(sim.diffValue)<1?'兩者幾乎相同':sim.diffValue>0?'我操作領先':'不操作領先';
 const diffRet=sim.diffReturnRate==null?'—':'<span class="'+tone(sim.diffReturnRate)+'">'+(sim.diffReturnRate>0?'+':sim.diffReturnRate<0?'−':'')+Math.abs(sim.diffReturnRate*100).toFixed(1)+'%</span>';
 const activeRet=sim.activeReturnRate==null?'':('（'+pct(sim.activePnl,sim.netContribution)+'）');
 const passiveRet=sim.passiveReturnRate==null?'':('（'+pct(sim.passivePnl,sim.netContribution)+'）');
 const b=sim.breakdown;
 const modeHint=sim.mode==='equity_linked'
  ?'連動模式：0050 1×、正2 2×、其他股票/股ETF 1×；債券與現金維持不變。'
  :'保守模式：只連動 0050（1×）與正2（2×）；其他持股與現金維持不變。';
 const levNote=b.lev2xValue?' 正2 以線性 2× 估算，未計長期波動耗損。':'';
 return '<div class="sim-diff-hero '+leadClass+'">'
 +'<small>兩者資產差異（我操作 − 不操作）</small>'
 +'<b class="'+tone(sim.diffValue)+'">'+signed(Math.round(sim.diffValue))+' 元（'+leadLabel+'）</b>'
 +'<span>超額 '+signed(Math.round(sim.diffShares*100)/100)+' 股 0050</span>'
 +'</div>'
 +'<div class="sim-compare">'
 +'<div class="sim-col"><h4>我操作</h4><span class="sim-val">'+money(sim.activeValue)+'</span><dl>'
 +'<div><dt>模擬損益</dt><dd class="'+tone(sim.activePnl)+'">'+signed(Math.round(sim.activePnl))+esc(activeRet)+'</dd></div>'
 +'<div><dt>等值股數</dt><dd>'+fmt(Math.round(sim.activeEquivalentShares*100)/100)+' 股</dd></div>'
 +'<div><dt>平均成本</dt><dd>'+(sim.activeAverageCost!=null?fmt2(sim.activeAverageCost):'—')+'</dd></div>'
 +'</dl></div>'
 +'<div class="sim-col"><h4>不操作 0050</h4><span class="sim-val">'+money(sim.passiveValue)+'</span><dl>'
 +'<div><dt>模擬損益</dt><dd class="'+tone(sim.passivePnl)+'">'+signed(Math.round(sim.passivePnl))+esc(passiveRet)+'</dd></div>'
 +'<div><dt>基準股數</dt><dd>'+fmt(Math.round(sim.passiveShares*100)/100)+' 股</dd></div>'
 +'<div><dt>平均成本</dt><dd>'+(sim.passiveAverageCost!=null?fmt2(sim.passiveAverageCost):'—')+'</dd></div>'
 +'</dl></div>'
 +'</div>'
 +defs([
  ['平均成本差',formatCostDiff(sim.diffAverageCost,sim.diffAverageCostRate)],
  ['報酬率差',diffRet],
  ['兩者打平點',esc(formatBreakeven(sim))]
 ])
 +'<p class="hint" style="margin:6px 0 0">'+esc(modeHint+levNote)+'</p>';
}
function renderBenchmarkSimulator(liveB){
 if(!liveB?.reportPrice)return '';
 const sim=simulate0050Scenario(liveB,simChangePct,simMode),head=simHeadline(sim);
 return '<section class="sim-card" id="benchmark-sim-card" aria-label="0050 漲跌情境試算">'
 +'<div class="sim-head"><h3>0050 漲跌情境試算</h3><button type="button" class="link" data-sim-reset>歸零</button></div>'
 +'<div class="sim-readout"><strong id="sim-delta-label" class="'+head.deltaTone+'">'+esc(head.delta)+'</strong><span id="sim-price-label">'+esc(head.priceText)+'</span></div>'
 +'<input id="sim-range" class="sim-slider" type="range" min="-50" max="50" step="1" value="'+Math.round(simChangePct)+'" aria-label="模擬 0050 漲跌幅">'
 +'<div class="sim-scale" aria-hidden="true"><span>−50%</span><span>−25%</span><span>0%</span><span>+25%</span><span>+50%</span></div>'
 +'<div class="sim-chips" role="group" aria-label="快速漲跌幅">'
 +SIM_PRESETS.map(p=>'<button type="button" class="chip '+(Math.round(simChangePct)===p?'active':'')+'" data-sim-pct="'+p+'" aria-pressed="'+(Math.round(simChangePct)===p)+'">'+(p>0?'+'+p+'%':p<0?'−'+Math.abs(p)+'%':'0%')+'</button>').join('')
 +'</div>'
 +'<div class="tabs sim-mode" role="group" aria-label="其他持股連動模式">'
 +'<button type="button" class="'+(simMode==='conservative'?'active':'')+'" data-sim-mode="conservative" aria-pressed="'+(simMode==='conservative')+'">保守（0050／正2）</button>'
 +'<button type="button" class="'+(simMode==='equity_linked'?'active':'')+'" data-sim-mode="equity_linked" aria-pressed="'+(simMode==='equity_linked')+'">連動（股票 1×，債券固定）</button>'
 +'</div>'
 +'<div id="benchmark-sim-output">'+renderBenchmarkSimOutput(sim)+'</div>'
 +'</section>';
}
function updateBenchmarkSim(){
 if(!activeLiveBenchmark?.reportPrice)return;
 const sim=simulate0050Scenario(activeLiveBenchmark,simChangePct,simMode),head=simHeadline(sim);
 const delta=$('#sim-delta-label'),price=$('#sim-price-label'),range=$('#sim-range'),out=$('#benchmark-sim-output');
 if(delta){delta.textContent=head.delta;delta.className=head.deltaTone;}
 if(price)price.textContent=head.priceText;
 if(range&&Number(range.value)!==Math.round(simChangePct))range.value=String(Math.round(simChangePct));
 document.querySelectorAll('[data-sim-pct]').forEach(btn=>{
  const on=Number(btn.dataset.simPct)===Math.round(simChangePct);
  btn.classList.toggle('active',on);btn.setAttribute('aria-pressed',String(on));
 });
 document.querySelectorAll('[data-sim-mode]').forEach(btn=>{
  const on=btn.dataset.simMode===simMode;
  btn.classList.toggle('active',on);btn.setAttribute('aria-pressed',String(on));
 });
 if(out)out.innerHTML=renderBenchmarkSimOutput(sim);
}
function reportsPage(){
 const r=client.report(state.account),missing=client.missingBenchmarks(state.account);
 const head='<div class="page-head"><h1>報表</h1><button class="link" data-page="more">返回更多</button></div><p class="hint" style="margin-top:-6px">'+esc(scopeLabel())+(r.model?' · 報告日 '+esc(slash(r.model.reportDate)):'')+'</p>'
 +(missing.length?'<div class="alert" style="margin-bottom:14px">有 '+missing.length+' 筆入出金缺 0050 基準價，基準比較會不準。<button class="link" data-backfill>補齊基準價</button></div>':'')
 +'<div class="tabs grid3" role="tablist">'+REPORT_TABS.map(([id,n])=>'<button class="'+(reportTab===id?'active':'')+'" data-report-tab="'+id+'" aria-pressed="'+(reportTab===id)+'">'+n+'</button>').join('')+'</div>';
 const actions='<div class="cash-row report-actions"><button data-export-pdf>匯出 PDF</button><button data-export-xls>匯出 Excel</button><button data-email-report>Email 摘要</button></div>';
 if(r.empty){activeLiveBenchmark=null;return head+'<div class="empty">目前沒有足夠資料產生報表：'+esc(r.empty)+'</div>';}
 const {model:m,quality:q,inventory:inv,cashflow:c,insights}=r,b=m.benchmark;
 let liveB=b;
 if(reportTab==='benchmark'||reportTab==='overview'){
  ensureReportLiveQuotes(b);
  liveB=applyLiveBenchmarkQuotes(b,liveQuotes,{fallbackQuotesById:savedQuotesFallbackMap()})||b;
  activeLiveBenchmark=liveB;
 }else{
  activeLiveBenchmark=null;
 }
 let body='';
 if(reportTab==='benchmark'){
  const rows=(b.dailyRows.length?b.dailyRows:b.series).slice().reverse();
  body=renderLiveBar(liveB)+benchmarkStrip(liveB)+renderBenchmarkSimulator(liveB)
  +(liveB.reportPrice?'<h3 class="mini-heading">每日追蹤</h3>'+lineChart(b.series,[{key:'equivalent',label:'操作等值股數',color:'#2f6f5e'},{key:'passive',label:'不操作基準',color:'#4a6fa5'}])
  +'<h3 class="mini-heading">計算規則</h3>'+defs([
   [liveB.isLiveComparison?'即時比對價':'報告日基準價',fmt2(liveB.reportPrice)],
   ['價格來源',esc(liveB.isLiveComparison?quoteSourceLabel(liveB.reportPriceSource)+'（即時試算）':liveB.reportPriceSource)],
   ['不操作平均成本',liveB.passiveAverageCost!=null?fmt2(liveB.passiveAverageCost):'—'],
   ['我操作平均成本',liveB.activeAverageCost!=null?fmt2(liveB.activeAverageCost):'—'],
   ['入金換算','次一交易日收盤價 × '+b.fractionalShareRatio],
   ['現金也換股',fmt(Math.round(liveB.cashEquivalentShares*100)/100)+' 股'],
   ['其他庫存等值',fmt(Math.round(liveB.otherEquivalentShares*100)/100)+' 股']
  ])
  +'<h3 class="mini-heading">主要績效列表</h3><div>'
  +(liveB.isLiveComparison?'<div class="lot" style="border-color:var(--accent)"><span><b>即時試算（'+esc(quoteSourceLabel(liveB.reportPriceSource))+'）</b><small>0050 '+fmt2(liveB.reportPrice)+' · 剩餘 '+fmt(Math.round(liveB.actualShares||0))+' 股 · 現金 '+fmt(Math.round(liveB.cash||0))+'</small></span><span class="trade-end"><b>'+fmt(Math.round((liveB.operationEquivalentShares||0)*100)/100)+'</b><small class="'+tone(liveB.excessShares)+'">'+signed(Math.round((liveB.excessShares||0)*100)/100)+' 股</small></span></div>':'')
  +rows.map((x,i)=>(i===10?'<details class="details"><summary>更早的 '+(rows.length-10)+' 天</summary>':'')+'<div class="lot"><span><b>'+esc(slash(x.fullDate||x.date))+'</b><small>0050 '+(x.price?fmt(x.price):'—')+' · 剩餘 '+fmt(Math.round(x.actualShares||0))+' 股 · 現金 '+fmt(Math.round(x.cash||0))+'</small></span><span class="trade-end"><b>'+fmt(Math.round((x.equivalent||0)*100)/100)+'</b><small class="'+tone(x.excess)+'">'+signed(Math.round((x.excess||0)*100)/100)+' 股</small></span></div>').join('')+(rows.length>10?'</details>':'')+'</div>':'');
 }else if(reportTab==='pnl'){
  body=strip(['本月淨利',signed(Math.round(m.monthSummary.net)),tone(m.monthSummary.net)],['今年淨利',signed(Math.round(m.yearSummary.net)),tone(m.yearSummary.net)])+defs([['報告日淨利',signed(Math.round(m.daySummary.net))],['本年費稅',money(m.yearSummary.costs)]])
  +'<h3 class="mini-heading">本月每日已實現損益</h3>'+bars(m.monthDailyRows)+'<h3 class="mini-heading">年度月別淨利</h3>'+bars(m.yearMonthlyRows)
  +'<h3 class="mini-heading">未實現庫存損益</h3>'+(inv.holdings.length?'<div>'+inv.holdings.map(h=>'<div class="lot"><span><b>'+esc(h.security)+'</b><small>'+fmt(h.shares)+' 股 · 成本 '+fmt(Math.round(h.cost))+' · 佔 '+pctv(h.concentration)+'</small></span><span class="trade-end"><b>'+fmt(Math.round(h.marketValue))+'</b><small class="'+tone(h.unrealized)+'">'+signed(Math.round(h.unrealized))+'</small></span></div>').join('')+'</div>':'<div class="empty">目前沒有庫存</div>');
 }else if(reportTab==='risk'){
  body=strip(['最大持股集中度',pctv(inv.maxConcentration)],['庫存估值',fmt(Math.round(inv.totalMarketValue))])+defs([['90 天以上成本',money(inv.agedCost)],['待回補股數',fmt(inv.openRebuyShares)]])
  +'<h3 class="mini-heading">持股集中度</h3>'+(inv.holdings.length?'<div>'+inv.holdings.map(h=>'<div class="lot"><span><b>'+esc(h.security)+'</b><small>'+fmt(h.shares)+' 股 · 最早買進 '+esc(slash(h.oldestBuy)||'—')+'</small></span><span class="trade-end"><b>'+pctv(h.concentration)+'</b><small>'+fmt(Math.round(h.marketValue))+'</small></span></div>').join('')+'</div>':'<div class="empty">目前沒有庫存</div>')
  +'<h3 class="mini-heading">庫存老化分布</h3>'+defs(inv.ageBuckets.map(x=>[esc(x.bucket),esc(x.lots)+' 筆 · '+esc(x.shares)+' 股 · '+esc(x.cost)]));
 }else if(reportTab==='cashflow'){
  const rows=c.rows.slice().reverse();
  body=strip(['累計入金',fmt(Math.round(c.deposits))],['累計出金',fmt(Math.round(c.withdraws))])+defs([['淨投入',money(c.netContribution)],['資金週轉率',pctv(c.turnoverRate)],['現金閒置率',pctv(c.cashRatio)]])
  +'<h3 class="mini-heading">現金流明細</h3>'+(rows.length?'<div>'+rows.slice(0,60).map(x=>'<div class="lot"><span><b>'+esc(slash(x.date))+' '+esc(CASH_NAMES[String(x.type).toLowerCase()]||(x.type==='BUY'?'買進':x.type==='SELL'?'賣出':x.type))+'</b><small>'+esc(['DEPOSIT','WITHDRAW'].includes(x.type)?'':x.security)+'</small></span><span class="trade-end"><b class="'+tone(x.amount)+'">'+signed(Math.round(x.amount))+'</b><small>累計 '+fmt(Math.round(x.running))+'</small></span></div>').join('')+'</div>'+(rows.length>60?'<p class="hint">只列最近 60 筆；完整明細請匯出 PDF。</p>':''):'<div class="empty">目前沒有現金流資料</div>');
 }else if(reportTab==='quality'){
  const list=m.matches.slice().reverse();
  body=strip(['勝率',pctv(q.winRate)],['賺賠比',q.payoffRatio?q.payoffRatio.toFixed(2):'—'])+defs([['Profit Factor',q.profitFactor?q.profitFactor.toFixed(2):'—'],['平均持有天數',q.avgHoldingDays?q.avgHoldingDays.toFixed(1)+' 天':'—'],['平均獲利',money(q.avgWin)],['平均虧損',money(q.avgLoss)],['最大單筆獲利',money(q.bestTrade)],['最大單筆虧損',money(q.worstTrade)],['費用侵蝕率',pctv(q.costDragRate)]])
  +'<h3 class="mini-heading">已配對交易</h3>'+(list.length?'<div>'+list.slice(0,60).map(x=>'<div class="lot"><span><b>'+esc(short(x.buyDate))+' → '+esc(short(x.sellDate))+'</b><small>'+fmt(x.matchedShares)+' 股 · '+fmt(x.buyPrice)+' / '+fmt(x.sellPrice)+'</small></span><span class="trade-end"><b class="'+tone(x.netProfit)+'">'+signed(Math.round(x.netProfit))+'</b></span></div>').join('')+'</div>'+(list.length>60?'<p class="hint">只列最近 60 筆；完整清單請匯出 PDF。</p>':''):'<div class="empty">目前沒有已配對交易</div>');
 }else{
  const liveOverviewHint='<div class="quote-bar" style="margin:0 0 10px"><span>'+(liveQuotesMeta.status==='loading'?'正在抓即時 0050 報價…':liveB.isLiveComparison?'即時比對 · '+esc(liveB.symbol||'0050')+' '+fmt2(liveB.reportPrice)+'（'+esc(quoteSourceLabel(liveB.reportPriceSource))+' · 試算不寫入）':'帳本基準價 · '+esc(liveB.symbol||'0050')+' '+(liveB.reportPrice?fmt2(liveB.reportPrice):'—'))+'</span><button type="button" class="link" data-live-benchmark-refresh'+(liveQuotesMeta.status==='loading'?' disabled':'')+'>'+icon('refresh')+'即時比對</button></div>';
  body=liveOverviewHint+benchmarkStrip(liveB)+defs([['總資產估值',money(c.totalAssets)],['本月已實現','<span class="'+tone(m.monthSummary.net)+'">'+signed(Math.round(m.monthSummary.net))+'</span>'],['今年已實現淨利','<span class="'+tone(m.yearSummary.net)+'">'+signed(Math.round(m.yearSummary.net))+'</span>'],['勝率',pctv(q.winRate)],['現金閒置率',pctv(c.cashRatio)],['Profit Factor',q.profitFactor?q.profitFactor.toFixed(2):'—'],['最大持股集中度',pctv(inv.maxConcentration)],['費用侵蝕率',pctv(q.costDragRate)]])
  +'<h3 class="mini-heading">提醒</h3>'+insights.map(i=>'<div class="'+(i.level==='info'?'notice':'alert')+'" style="margin-bottom:8px"><strong>'+esc(i.title)+'</strong><br>'+esc(i.text)+'</div>').join('')
  +'<h3 class="mini-heading">資產曲線</h3>'+lineChart(m.assetSeries,[{key:'assets',label:'帳面資產',color:'#2f6f5e'},{key:'cash',label:'現金',color:'#4a6fa5'}]);
 }
 return head+actions+body;
}
// A fills missing deposit/withdraw benchmark prices silently before every export; B shows a button instead, because it writes to the shared ledger.
async function backfillBenchmarks(button){
 const rows=client.missingBenchmarks(state.account),code=state.defaultCode;if(!rows.length)return 0;if(!code)throw new Error('帳本沒有預設股票，無法查 0050 基準價。');
 if(button){button.disabled=true;button.textContent='正在查基準價…';}
 try{const tx=rows.map(r=>({...r,t:state.trades.find(t=>t.id===r.id)})),found=[];
  for(const r of tx){const b=await benchmarkFor(stocks[code],code,r.date).catch(()=>null);if(b&&Number(b.benchmarkPrice)>0)found.push({id:r.id,fields:b});}
  if(!found.length){toast('查不到基準價，請稍後再試。');return 0;}
  setState(await client.commit({kind:'backfillBenchmarks',rows:found}));render();toast('已回補 '+found.length+' 筆入出金 0050 基準價');return found.length;
 }finally{if(button?.isConnected){button.disabled=false;button.textContent='補齊基準價';}}
}
function download(name,type,text){const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportPdf(){const {model,html}=client.reportPdf(state.account),w=window.open('','_blank');
 if(!w){download('jackstock-report-'+model.reportDate+'.html','text/html;charset=utf-8',html);return toast('瀏覽器擋住新視窗，已改下載 HTML，開啟後可列印成 PDF');}
 w.document.open();w.document.write(html);w.document.close();w.focus();w.setTimeout(()=>w.print(),600);toast('報告已開啟，列印時選「儲存為 PDF」');}
function exportXls(){download('stock-ledger-'+today()+'.xls','application/vnd.ms-excel;charset=utf-8',client.reportXls(state.account));toast('Excel 檔已匯出');}
function emailReport(){const r=client.report(state.account);if(r.empty)return toast(r.empty);const m=r.model,to=state.user.email||'';
 const body=['Jackstock '+m.portfolioName+' 交易報告','報告日期：'+m.reportDate,'當日交易：'+fmt(m.dayTransactions.length)+' 筆','當日已實現淨利：'+money(m.daySummary.net),m.reportMonth+' 月累計淨利：'+money(m.monthSummary.net),m.reportYear+' 年累計淨利：'+money(m.yearSummary.net),'目前持股：'+fmt(m.inventoryShares)+' 股','現金餘額：'+money(m.metrics.cash),'帳面資產：'+money(m.assetSeries.at(-1)?.assets||0),'','PDF 附件：請在報表頁點「匯出 PDF」後儲存，再手動附上。'].join('\n');
 window.location.href='mailto:'+encodeURIComponent(to)+'?subject='+encodeURIComponent('Jackstock '+m.reportDate+' 交易報告摘要')+'&body='+encodeURIComponent(body);}
// JSON backup: the same stockbook-backup-v2 file A downloads and restores, so either version can read the other's.
async function downloadBackup(source='LOCAL_EXPORT'){const env=await client.backup(source);download('stockbook_backup_'+new Date().toISOString().slice(0,10)+(source==='PRE_RESTORE'?'_before_restore':'')+'.json','application/json',JSON.stringify(env,null,2));return env;}
let pendingRestore=null,driveStatus=null;
function backupSheet(){
 const d=driveStatus,drive=d?(d.connected?defs([['Google Drive',esc(d.connectedEmail||'已連結')],['每日備份',d.enabled?'開啟':'停止'],['上次備份',esc(d.lastBackupAt?stamp(d.lastBackupAt):'尚未備份')],['狀態',esc(d.lastStatus||'—')]])+'<div class="cash-row"><button data-drive-run>立即備份</button><button data-drive-folder '+(d.folderId?'':'disabled')+'>開啟資料夾</button><button data-drive-disconnect>解除連結</button></div>':'<p class="hint">尚未連結 Google Drive。連結後每天自動備份到你的 Drive（沿用 A 版的雲端備份服務）。</p><button class="secondary wide" data-drive-connect>連結 Google Drive</button>'):'<p class="hint" id="drive-loading">正在讀取 Google Drive 備份狀態…</p>';
 sheet('資料備份','<p class="eyebrow sheet-eyebrow">JSON 備份</p><p class="hint">格式和 A 版的備份檔相同（含 SHA-256 驗證碼），A、B 可以互相還原。</p><div class="sheet-actions"><button class="secondary" data-backup-download>下載備份</button><button class="secondary" data-backup-restore>從備份還原</button></div><input type="file" id="restore-file" accept=".json,application/json" hidden>'
 +'<p class="eyebrow sheet-eyebrow" style="margin-top:22px">Google Drive 自動備份</p><div id="drive-box">'+drive+'</div>');
 if(!d)client.driveStatus().then(s=>{driveStatus=s;if($('#drive-box'))backupSheet();}).catch(e=>{const box=$('#drive-box');if(box)box.innerHTML='<div class="error">無法讀取 Google Drive 備份狀態：'+esc(errorText(e))+'</div><button class="secondary wide" data-drive-connect>連結 Google Drive</button>';});
}
async function chooseRestore(file){
 const text=await file.text(),info=await client.readBackup(text);pendingRestore=info;
 sheet('從備份還原','<p class="notice">還原會用備份檔取代雲端上這個帳號的<b>全部資料</b>，包括其他投資帳本與設定，不只是目前這本（A、B 共用的正式資料）。請先下載目前資料的安全備份，確認檔案存好後再還原。</p>'+defs([['備份時間',esc(info.createdAt?stamp(info.createdAt):'—')],['來源',esc(info.source||'舊版格式')],['目前資料筆數',fmt(info.current)],['備份資料筆數',fmt(info.incoming)]])+(info.incoming<info.current?'<div class="alert">備份的資料比目前少，還原後較新的紀錄會消失。</div>':'')+'<button class="secondary wide" data-restore-safety>1. 下載目前資料的安全備份</button><label class="check-row" style="margin-top:12px"><input type="checkbox" id="restore-ok" disabled><span>我已確認安全備份檔存在這台裝置上</span></label><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-restore disabled>2. 還原</button></div>');
}

// 對帳：從 Google Drive 指定資料夾，依檔名關鍵字（例如 jack、penny）找出每個帳戶最新的券商 CSV。
let driveFound=null;
function driveAccounts(){const saved=state.driveImport.keywords||{};return accounts.filter(a=>a.id!=='all').map(a=>({id:a.id,name:a.full,keyword:saved[a.id]??defaultKeyword(a.name)}));}
function driveBox(){const d=state.driveImport;return '<p class="eyebrow sheet-eyebrow">Google Drive</p>'+(d.folderId?'<div class="sheet-actions" style="margin-top:6px"><button class="secondary" data-drive-find>找最新的 CSV</button><button class="secondary" data-drive-setup>資料夾與關鍵字</button></div><p class="hint">資料夾：'+esc(d.folderName||d.folderId)+'</p>':'<p class="hint">設定一個 Drive 資料夾後，B 會依檔名裡的關鍵字（例如 jack、penny）找出各帳戶最新的 CSV。</p><button class="secondary wide" data-drive-setup>設定 Drive 資料夾</button>')+'<div style="height:18px"></div>';}
function driveSetupSheet(){const d=state.driveImport;sheet('Drive 資料夾與關鍵字','<form id="drive-setup-form"><div id="form-error" role="alert"></div><div class="form-field"><label for="dv-folder">Drive 資料夾連結</label><input id="dv-folder" name="folder" required placeholder="https://drive.google.com/drive/folders/…" value="'+esc(d.folderId?'https://drive.google.com/drive/folders/'+d.folderId:'')+'"></div><p class="eyebrow sheet-eyebrow">檔名關鍵字</p><p class="hint">檔名包含這個字（不分大小寫）的 CSV 會匯入到對應的帳戶。留空表示這個帳戶不從 Drive 匯入。</p>'+driveAccounts().map(a=>'<div class="form-field"><label for="dv-'+esc(a.id)+'">'+esc(a.name)+'</label><input id="dv-'+esc(a.id)+'" name="kw:'+esc(a.id)+'" value="'+esc(a.keyword)+'"></div>').join('')+'<p class="hint">儲存時會開啟 Google 視窗，請允許 B 版「查看 Google Drive 檔案」。B 只會讀取，不會修改 Drive。</p><div class="sticky-submit"><button class="primary wide" type="submit">儲存</button></div></form>');}
async function submitDriveSetup(f){if(!f.reportValidity())return;const box=f.querySelector('#form-error'),folderId=parseFolderId(f.elements.folder.value);box.innerHTML='';
 if(!folderId){box.innerHTML='<div class="error">看不懂這個連結。請在 Drive 打開資料夾，複製網址列的連結貼上。</div>';return;}
 const keywords=Object.fromEntries(Array.from(f.querySelectorAll('[name^="kw:"]')).map(x=>[x.name.slice(3),x.value.trim()]));
 let name='';try{name=await client.driveFolderName(folderId);}catch(e){if(f.isConnected){box.innerHTML='<div class="error">'+esc(errorText(e))+'</div>';}return;}
 if(!f.isConnected)return;
 submitForm(f,{kind:'saveDriveImport',fields:{folderId,folderName:name,keywords}},()=>{toast('已設定 Drive 資料夾：'+(name||folderId));importSheet();});}
async function driveFind(b){b.disabled=true;b.textContent='正在讀取 Drive…';
 try{const files=await client.driveFiles(state.driveImport.folderId),rows=latestByAccount(files,driveAccounts());driveFound=rows;driveFoundSheet(files.length);}
 finally{if(b.isConnected){b.disabled=false;b.textContent='找最新的 CSV';}}}
function driveFoundSheet(total){const rows=driveFound||[],ready=rows.filter(r=>r.file);
 sheet('Drive 上最新的 CSV','<p class="hint">資料夾「'+esc(state.driveImport.folderName||state.driveImport.folderId)+'」共 '+total+' 個 CSV。每個帳戶取檔名含關鍵字、最新修改的一個。重複的成交列會自動略過。</p><div>'+rows.map(r=>{const done=r.file&&state.batches.some(x=>x.filename===r.file.name&&x.account===r.account);return '<div class="lot"><span><b>'+esc(accountName(r.account))+' · 「'+esc(r.keyword)+'」</b><small>'+(r.file?esc(r.file.name)+' · '+esc(stamp(r.file.modifiedTime))+(done?' · 已匯入過':''):'找不到檔名含這個關鍵字的 CSV')+'</small></span>'+(r.file?'<button class="link" data-drive-import="'+esc(r.account)+'">匯入</button>':'')+'</div>';}).join('')+'</div>'+(ready.length>1?'<button class="primary wide" style="margin-top:14px" data-drive-import-all>全部匯入（'+ready.length+' 個檔案）</button>':''));}
async function driveImport(ids,b){const rows=(driveFound||[]).filter(r=>r.file&&ids.includes(r.account));if(!rows.length)return;b.disabled=true;const label=b.textContent;const before=state.reconciliation.filter(l=>!l.settled).length,done=[];
 try{for(const r of rows){b.textContent='正在匯入 '+r.file.name+'…';const text=await client.driveDownload(r.file),next=await client.commit({kind:'importFile',account:r.account,sourceType:'BROKER_CSV',text,filename:r.file.name});setState(next);const x=next.batches[0];done.push(accountName(r.account)+' 新增 '+(x?.created||0)+(x?.duplicate?'、重複 '+x.duplicate:''));}}
 finally{if(b.isConnected){b.disabled=false;b.textContent=label;}}
 const open=state.reconciliation.filter(l=>!l.settled).length;closeSheet(false);reconTab='open';go('reconcile');toast('匯入完成：'+done.join('；')+'；對帳異常 '+open+' 筆'+(open!==before?'（原本 '+before+'）':''));}

const BROKER_CHOICES=[['broker-cathay','國泰證券'],['broker-yuanta','元大證券'],['broker-fubon','富邦證券'],['broker-sino','永豐金證券'],['broker-kgi','凱基證券'],['broker-capital','群益證券'],['broker-other','其他']];
// A new ledger in Firestore can't be read before it exists, so a denied read also offers creation; the client refuses to overwrite.
function missingLedger(e){const c=String(e?.code||'');return c==='stockbook/no-ledger'||c.includes('permission-denied');}
function createLedgerView(){return '<section class="recon-card" style="margin-top:18px"><h2 style="font-size:17px;margin:0 0 6px">第一次使用：建立新帳本</h2><p class="hint">'+esc(lastNamespace?'帳本名稱：'+lastNamespace:'使用登入帳號 '+(identity?.email||'')+' 的帳本')+'。如果你在 A 版已經有帳本，請不要建立，先確認上面的帳本名稱。已經有資料的帳本不會被覆蓋。</p><form id="create-ledger-form"><div class="form-field"><label for="n-portfolio">帳本名稱</label><input id="n-portfolio" name="portfolioName" value="0050 策略帳本" required></div><div class="form-pair"><div class="form-field"><label for="n-broker">券商</label><select id="n-broker" name="brokerId">'+BROKER_CHOICES.map(([v,n])=>'<option value="'+v+'">'+n+'</option>').join('')+'</select></div><div class="form-field"><label for="n-account">帳戶名稱</label><input id="n-account" name="accountName" value="主帳戶" required></div></div><div id="form-error" role="alert"></div><button class="primary wide" type="submit">建立新帳本</button></form></section>';}
function selectAccounts(name,id,value,exclude=''){return '<select id="'+id+'" name="'+name+'">'+accounts.filter(a=>a.id!=='all'&&a.id!==exclude).map(a=>'<option value="'+esc(a.id)+'" '+(value===a.id?'selected':'')+'>'+esc(a.full)+'</option>').join('')+'</select>';}
function needAccounts(){if(accounts.some(a=>a.id!=='all'))return false;structureSheet();toast('請先新增一個券商帳戶。');return true;}
function transfersSheet(){const list=state.transfers;sheet('現金轉帳','<p class="hint">券商帳戶之間移動現金，不算入金或出金，本金不會重複計算（同 A 版）。</p>'+(list.length?'<div class="list">'+list.map(x=>'<button class="trade-row" data-transfer="'+esc(x.id)+'"><span class="trade-icon cash">轉</span><span class="trade-main"><strong>'+esc(accountName(x.from))+' → '+esc(accountName(x.to))+'</strong><small>'+esc(slash(x.date))+(x.fee?' · 費用 '+fmt(x.fee):'')+(x.note?' · '+esc(x.note):'')+'</small></span><span class="trade-end"><b>'+fmt(x.amount)+'</b><small>現金</small></span></button>').join('')+'</div>':'<div class="empty">還沒有現金轉帳</div>')+'<button class="primary wide" style="margin-top:16px" data-transfer="">新增現金轉帳</button>');}
function transferForm(id){if(needAccounts())return;if(accounts.filter(a=>a.id!=='all').length<2)return toast('至少要有兩個券商帳戶才能轉帳。');const x=state.transfers.find(t=>t.id===id),from=x?.from||(state.account!=='all'?state.account:accounts.find(a=>a.id!=='all').id),to=x?.to||accounts.find(a=>a.id!=='all'&&a.id!==from).id;
 sheet(x?'編輯現金轉帳':'新增現金轉帳','<form id="transfer-form" data-edit-id="'+esc(id||'')+'"><div id="form-error" role="alert"></div><div class="form-field"><label for="t-from">轉出帳戶</label>'+selectAccounts('from','t-from',from)+'</div><div class="form-field"><label for="t-to">轉入帳戶</label>'+selectAccounts('to','t-to',to)+'</div><div class="form-pair"><div class="form-field"><label for="t-date">日期</label><input id="t-date" name="date" type="date" max="'+today()+'" value="'+esc(x?.date||today())+'" required></div><div class="form-field"><label for="t-amount">金額</label><input id="t-amount" name="amount" type="number" inputmode="decimal" min="1" step="1" value="'+esc(x?.amount||'')+'" required></div></div><div class="form-pair"><div class="form-field"><label for="t-fee">費用 <small>轉出帳戶負擔</small></label><input id="t-fee" name="fee" type="number" inputmode="decimal" min="0" step="1" value="'+esc(x?.fee??0)+'"></div><div class="form-field"><label for="t-note">備註</label><input id="t-note" name="note" value="'+esc(x?.note||'')+'"></div></div><div class="sticky-submit"><button class="primary wide" type="submit">儲存轉帳</button></div></form>'+(x?'<button class="danger-link" data-delete-transfer="'+esc(x.id)+'">刪除這筆轉帳</button>':''));}
function positionsSheet(){const list=state.positions;sheet('股票轉戶','<p class="hint">記錄股票從一個帳戶轉到另一個帳戶，以及原始成本。和 A 版一樣只做紀錄，不會自動移動庫存。</p>'+(list.length?'<div class="list">'+list.map(x=>'<button class="trade-row" data-position="'+esc(x.id)+'"><span class="trade-icon cash">移</span><span class="trade-main"><strong>'+esc(stockName(x.code))+'<span class="code">'+esc(ticker(x.code))+'</span></strong><small>'+esc(slash(x.date))+' · '+esc(accountName(x.from))+' → '+esc(accountName(x.to))+'</small></span><span class="trade-end"><b>'+fmt(x.shares)+' 股</b><small>成本 '+fmt(x.basis)+'</small></span></button>').join('')+'</div>':'<div class="empty">還沒有股票轉戶</div>')+'<button class="primary wide" style="margin-top:16px" data-position="">新增股票轉戶</button>');}
function positionForm(id){if(needAccounts())return;if(accounts.filter(a=>a.id!=='all').length<2)return toast('至少要有兩個券商帳戶才能轉戶。');const x=state.positions.find(t=>t.id===id),from=x?.from||(state.account!=='all'?state.account:accounts.find(a=>a.id!=='all').id),to=x?.to||accounts.find(a=>a.id!=='all'&&a.id!==from).id,code=x?.code||state.defaultCode||Object.keys(stocks)[0];
 sheet(x?'編輯股票轉戶':'新增股票轉戶','<form id="position-form" data-edit-id="'+esc(id||'')+'"><div id="form-error" role="alert"></div><div class="form-field"><label for="p-code">股票</label><select id="p-code" name="code">'+Object.keys(stocks).map(k=>'<option value="'+esc(k)+'" '+(k===code?'selected':'')+'>'+esc(stocks[k].symbol+' '+stocks[k].name)+'</option>').join('')+'</select></div><div class="form-field"><label for="p-from">轉出帳戶</label>'+selectAccounts('from','p-from',from)+'</div><div class="form-field"><label for="p-to">轉入帳戶</label>'+selectAccounts('to','p-to',to)+'</div><div class="form-pair"><div class="form-field"><label for="p-date">日期</label><input id="p-date" name="date" type="date" max="'+today()+'" value="'+esc(x?.date||today())+'" required></div><div class="form-field"><label for="p-shares">股數</label><input id="p-shares" name="shares" type="number" inputmode="numeric" min="1" step="1" value="'+esc(x?.shares||'')+'" required></div></div><div class="form-pair"><div class="form-field"><label for="p-basis">原始成本（總額）</label><input id="p-basis" name="basis" type="number" inputmode="decimal" min="0" step="0.01" value="'+esc(x?.basis??'')+'" required></div><div class="form-field"><label for="p-note">備註</label><input id="p-note" name="note" value="'+esc(x?.note||'')+'"></div></div><div class="sticky-submit"><button class="primary wide" type="submit">儲存轉戶</button></div></form>'+(x?'<button class="danger-link" data-delete-position="'+esc(x.id)+'">刪除這筆轉戶</button>':''));}
function structureSheet(){const p=state.portfolios;sheet('帳本與券商帳戶','<p class="eyebrow sheet-eyebrow">投資帳本</p><div class="list">'+p.map(x=>'<button class="menu-row" data-portfolio-edit="'+esc(x.id)+'">'+icon('book')+'<span><strong>'+esc(x.name)+'</strong><small>'+(x.id===state.portfolioId?'目前使用 · 點一下改名':'點一下改名')+'</small></span>'+icon('arrow')+'</button>').join('')+'</div><button class="link" data-portfolio-edit="">'+icon('plus')+'新增投資帳本</button>'
 +'<p class="eyebrow sheet-eyebrow">券商帳戶 · '+esc(p.find(x=>x.id===state.portfolioId)?.name||'')+'</p><div class="list">'+state.allAccounts.map(a=>'<button class="menu-row" data-account-edit="'+esc(a.id)+'">'+icon('bank')+'<span><strong>'+esc(a.broker+' · '+a.name)+'</strong><small>'+[a.isDefault?'預設':'',a.active?'啟用中':'已停用',a.masked].filter(Boolean).map(esc).join(' · ')+'</small></span>'+(a.active?'':'<span class="tag">停用</span>')+icon('arrow')+'</button>').join('')+'</div><button class="link" data-account-edit="">'+icon('plus')+'新增券商帳戶</button>');}
function portfolioForm(id){const x=state.portfolios.find(p=>p.id===id);sheet(x?'帳本改名':'新增投資帳本','<form id="portfolio-form" data-edit-id="'+esc(id||'')+'"><div id="form-error" role="alert"></div><div class="form-field"><label for="pf-name">帳本名稱</label><input id="pf-name" name="name" value="'+esc(x?.name||'')+'" required></div>'+(x?'':'<p class="hint">新帳本建立後，到「切換帳本與帳戶」切過去，再新增券商帳戶。</p>')+'<div class="sticky-submit"><button class="primary wide" type="submit">儲存</button></div></form>');}
function accountForm(id){const a=state.allAccounts.find(x=>x.id===id);sheet(a?'編輯券商帳戶':'新增券商帳戶','<form id="account-form" data-edit-id="'+esc(id||'')+'"><div id="form-error" role="alert"></div><div class="form-field"><label for="ac-broker">券商</label><select id="ac-broker" name="brokerId" '+(a?'disabled':'')+'>'+state.brokers.map(b=>'<option value="'+esc(b.id)+'" '+((a?.brokerId||'broker-cathay')===b.id?'selected':'')+'>'+esc(b.name)+'</option>').join('')+'</select></div><div class="form-field"><label for="ac-name">帳戶名稱</label><input id="ac-name" name="name" value="'+esc(a?.name||'')+'" required></div><div class="form-pair"><div class="form-field"><label for="ac-masked">帳號 <small>選填，可遮罩</small></label><input id="ac-masked" name="masked" value="'+esc(a?.masked||'')+'"></div><div class="form-field"><label for="ac-branch">分公司 <small>選填</small></label><input id="ac-branch" name="branch" value="'+esc(a?.branch||'')+'"></div></div><label class="check-row"><input type="checkbox" name="isDefault" value="true" '+(a?.isDefault?'checked':'')+'><span><b>設為預設帳戶</b></span></label>'+(a?'<label class="check-row"><input type="checkbox" name="active" value="true" '+(a.active?'checked':'')+'><span><b>啟用</b><small>停用後不會出現在記帳的帳戶選單，歷史紀錄保留</small></span></label>':'')+'<div class="sticky-submit"><button class="primary wide" type="submit">儲存帳戶</button></div></form>'+(a&&!a.used?'<button class="danger-link" data-delete-account="'+esc(a.id)+'">刪除這個帳戶</button>':a?'<p class="hint">這個帳戶已有紀錄，不能刪除，可以停用。</p>':''));}
function feesSheet(brokerId){const main=state.allAccounts.find(a=>a.id===state.account)||state.allAccounts.find(a=>a.isDefault)||state.allAccounts[0],used=[...new Set([main?.brokerId,...state.allAccounts.map(a=>a.brokerId)].filter(Boolean))],list=used.map(id=>state.brokers.find(b=>b.id===id)).filter(Boolean),b=list.find(x=>x.id===brokerId)||list[0],st=state.settings;
 sheet('費率與帳本設定',(b?'<form id="fee-form"><div id="form-error" role="alert"></div><p class="eyebrow sheet-eyebrow">券商費率</p><div class="form-field"><label for="fe-broker">券商</label><select id="fe-broker" name="brokerId">'+list.map(x=>'<option value="'+esc(x.id)+'" '+(x===b?'selected':'')+'>'+esc(x.name)+'</option>').join('')+'</select></div><div class="form-pair"><div class="form-field"><label for="fe-rate">手續費率</label><input id="fe-rate" name="feeRate" type="number" step="any" min="0" value="'+b.fees.feeRate+'" required></div><div class="form-field"><label for="fe-discount">折扣（0.28 = 2.8 折）</label><input id="fe-discount" name="discountRate" type="number" step="any" min="0" max="1" value="'+b.fees.discountRate+'" required></div></div><div class="form-pair"><div class="form-field"><label for="fe-min">最低手續費</label><input id="fe-min" name="minFee" type="number" step="any" min="0" value="'+b.fees.minFee+'" required></div><div class="form-field"><label for="fe-stock">股票交易稅率</label><input id="fe-stock" name="stockSellTaxRate" type="number" step="any" min="0" value="'+b.fees.stockSellTaxRate+'" required></div></div><div class="form-field"><label for="fe-etf">ETF 交易稅率</label><input id="fe-etf" name="etfSellTaxRate" type="number" step="any" min="0" value="'+b.fees.etfSellTaxRate+'" required></div><p class="hint">各股票適用股票或 ETF 稅率，可在「股票清單」修改類型。</p><button class="primary wide" type="submit">儲存費率</button></form>':'')
 +'<form id="settings-form" style="margin-top:22px"><div id="form-error" role="alert"></div><p class="eyebrow sheet-eyebrow">帳本設定</p><div class="form-pair"><div class="form-field"><label for="st-default">預設股票 <small>入出金基準</small></label><select id="st-default" name="defaultSecurity">'+Object.values(stocks).map(x=>'<option value="'+esc(x.symbol)+'" '+(x.symbol===st.defaultSecurity?'selected':'')+'>'+esc(x.symbol+' '+x.name)+'</option>').join('')+'</select></div><div class="form-field"><label for="st-offset">買回價差</label><input id="st-offset" name="defaultRebuyOffset" type="number" step="any" min="0" value="'+st.defaultRebuyOffset+'"></div></div><div class="form-pair"><div class="form-field"><label for="st-core">核心持股底線（股）</label><input id="st-core" name="coreHoldingShares" type="number" step="1" min="0" value="'+st.coreHoldingShares+'"></div><div class="form-field"><label for="st-alloc">費稅分攤</label><select id="st-alloc" name="feeAllocationMethod"><option value="BY_SHARES" '+(st.feeAllocationMethod==='BY_SHARES'?'selected':'')+'>依股數</option><option value="BY_GROSS_AMOUNT" '+(st.feeAllocationMethod==='BY_GROSS_AMOUNT'?'selected':'')+'>依金額</option></select></div></div><div class="form-pair"><div class="form-field"><label for="st-price">對帳價格容忍</label><input id="st-price" name="priceTolerance" type="number" step="any" min="0" value="'+st.priceTolerance+'"></div><div class="form-field"><label for="st-amount">對帳金額容忍</label><input id="st-amount" name="amountTolerance" type="number" step="any" min="0" value="'+st.amountTolerance+'"></div></div><button class="primary wide" type="submit">儲存帳本設定</button></form>');}
function ticker(id){return stocks[id]?.symbol||id;}

function stockName(id){return stocks[id]?.name||'未命名股票';}

function accountName(id){return accounts.find(a=>a.id===id)?.name||'已停用帳戶';}

function stamp(v){if(!v)return '尚無時間';const d=new Date(v);return Number.isNaN(d.valueOf())?v:new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'short',hour12:false}).format(d);}

function setState(next){state=next;stocks=next.stocks;accounts=next.accounts;}
// Saves return at once and sync in the background (cloud-client commit). The badge shows a pending write; a failed one
// puts the screen back to the cloud version and stays on screen until dismissed, so it can't be missed like a toast.
function syncChanged({pending,waiting,error,lost},api){
 if(api!==client)return;
 const badge=$('#sync-status');badge.textContent=waiting?'等網路恢復後自動同步':'同步中…';badge.hidden=!pending;
 if(!error||!identity)return;
 const view=api.view();if(view){setState(view);render();}
 $('#sync-error').innerHTML='<div class="error"><span>剛才 '+(lost||1)+' 筆修改沒有存到雲端：'+esc(errorText(error))+' 畫面已改回雲端上最新的帳本，請檢查後再輸入一次沒存到的部分。</span><button class="link" data-dismiss-sync>知道了</button></div>';
 $('#sync-error').hidden=false;
}
addEventListener('beforeunload',e=>{if(client?.syncing){e.preventDefault();e.returnValue='';}});

function reconItems(){return selected(state.reconciliation.map(x=>({...x,account:x.brokerAccountId})));}
function issues(){return reconItems().filter(x=>!x.settled);}

function buybacks(){return selected(state.rebuy);}

function authView(){return '<div class="page-title" style="margin-top:34px"><h1>你的帳本，新的手機介面</h1><p>使用原有 Google 或已設定的 Email／密碼登入</p></div><div class="notice">A、B 版共用原本的帳本。<br>B 版新增、修改或刪除交易，會寫入正式資料。</div>'+(authError?'<div class="'+(noLedger?'notice':'error')+'" role="alert">'+esc(authError)+'</div>':'')+(noLedger&&identity&&!loading?createLedgerView():'')+'<button class="primary wide" data-login '+(loading?'disabled':'')+'>'+(loading?'正在連接帳本…':identity?'重新載入帳本':'使用 Google 登入')+'</button>'+(!identity?'<button class="link" data-login-redirect '+(loading?'disabled':'')+'>登入視窗被擋住？使用重新導向登入</button><details class="details" style="margin-top:20px"><summary>使用 Email／密碼登入</summary><p class="hint">首次設定請先用 Google 登入，再到「更多 → 帳號登入方式」。</p><form id="email-login-form"><div class="form-field"><label for="login-email">Email</label><input id="login-email" type="email" name="email" value="punktoggy@gmail.com" autocomplete="username" readonly></div><div class="form-field"><label for="login-password">密碼</label><input id="login-password" type="password" name="password" autocomplete="current-password" required '+(loading?'disabled':'')+'></div><button class="secondary wide" type="submit" '+(loading?'disabled':'')+'>使用 Email／密碼登入</button></form></details>':'')+'<details class="details" style="margin-top:25px"><summary>A 版使用自訂雲端帳本名稱</summary><form id="namespace-form"><div class="form-field"><label for="namespace">雲端帳本名稱</label><input id="namespace" name="namespace" autocomplete="off" placeholder="未設定時留白，使用登入帳號"></div><button class="secondary wide" type="submit">載入這個帳本</button></form></details><p class="quiet">未登入前不會建立或顯示樣本交易。<br>只有在雲端找不到帳本時，才會出現建立新帳本。</p><a class="link" href="https://jackstock-ed2d2.web.app" target="_blank" rel="noopener">開啟 A 版'+icon('arrow')+'</a>';}

async function accountSecuritySheet(){
 if(!client?.nativeAuth.isOwner())throw Object.assign(new Error('此設定只供原帳本擁有者。'),{code:'auth/native-owner-required'});
 const ticket=authEpoch,status=await client.nativeAuth.status();if(ticket!==authEpoch||!state)return;
 const body='<div class="notice">Google 與 Email／密碼會登入同一個既有管理帳號與帳本。</div><dl class="definition"><div><dt>Email</dt><dd>'+esc(status.email)+'</dd></div><div><dt>雲端帳本</dt><dd>'+esc(status.namespace)+'</dd></div><div><dt>登入方式</dt><dd>Google'+(status.hasPassword?' ＋ Email／密碼':'')+'</dd></div></dl>';
 if(status.hasPassword)return sheet('帳號登入方式',body+'<p class="hint">此帳號已支援密碼登入。使用既有密碼；忘記時可由你本人寄送官方重設信。</p><button class="secondary wide" data-native-reset>寄送密碼重設信</button>');
 sheet('設定 Email／密碼登入',body+'<p class="hint">請先確認 Google 身分，密碼由你自行輸入；完成後保留原 Google 登入。</p><button class="secondary wide" data-native-reauth>以 Google 重新驗證本人</button><button class="link" data-native-reauth-redirect>驗證視窗被擋住？使用重新導向</button><form id="native-password-form"><div class="form-field"><label for="native-email">Email</label><input id="native-email" type="email" value="'+esc(status.email)+'" autocomplete="username" readonly></div><fieldset style="border:0;padding:0;margin:0" '+(status.canSetPassword?'':'disabled')+'><div class="form-field"><label for="native-password">新密碼</label><input id="native-password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="4096" required></div><div class="form-field"><label for="native-password-confirm">再次輸入新密碼</label><input id="native-password-confirm" name="confirmation" type="password" autocomplete="new-password" minlength="12" maxlength="4096" required></div><p class="hint">至少 12 個字元。密碼直接送至 Firebase，不會寫入帳本。</p><button class="primary wide" type="submit">確認新增密碼登入</button></fieldset><div id="native-password-error" class="error" role="alert" hidden></div></form>');
}
async function submitEmailLogin(form){
 let email=form.elements.email.value,password=form.elements.password.value;form.reset();loading=true;authError='';render();
 try{await client.signInPassword(email,password);}catch(error){authError=errorText(error);}finally{email='';password='';loading=false;if(!state)render();}
}
async function submitNativePassword(form){
 let password=form.elements.password.value,confirmation=form.elements.confirmation.value;form.reset();const button=form.querySelector('[type="submit"]');button.disabled=true;
 try{await client.nativeAuth.linkPassword(password,confirmation);if(form.isConnected){closeSheet();toast('已新增密碼登入，Google 與原帳本保持不變');}}
 catch(error){if(form.isConnected){const box=form.querySelector('#native-password-error');box.textContent=errorText(error);box.hidden=false;}}
 finally{password='';confirmation='';if(button.isConnected)button.disabled=false;}
}



function formFields(){const f=$('#trade-form'),fields=Object.fromEntries(new FormData(f));fields.id=f.dataset.editId;const costs=client.costs(fields);fields.fee=fields.fee===''?costs.fee:Number(fields.fee);fields.tax=fields.tax===''?costs.tax:Number(fields.tax);fields.sources=sourceIds(f).join(',');fields.dayTrade=fields.dayTrade==='1'||fields.borrow==='day'||fields.buyKind==='day'?'1':'';if(fields.borrow==='day')fields.borrow='';if(fields.dayTrade)fields.dayPicks=dayPickIds(f).join(',');delete fields.dayPick;fields.rebuyIds=fields.buyKind==='rebuy'?pickedIds(f,'rebuyPick'):'';fields.cycle=fields.buyKind==='cycle'?pickedIds(f,'cyclePick'):'';delete fields.rebuyPick;delete fields.cyclePick;delete fields.pickOrder;delete fields.buyKind;return fields;}
// 當沖專區: the latest 3 days with day trades (or one picked day), per stock and account: what was offset and its P&L, and what is left.
const DAY_ZONE_DAYS=3;
function dayZoneDates(){return [...new Set(selected(state.trades).filter(t=>t.dayTrade&&t.date<=today()).map(t=>t.date))].sort().reverse().slice(0,DAY_ZONE_DAYS);}
function dayTradeSheet(date){const days=date?[date]:dayZoneDates();
 sheet('當沖專區','<div class="form-field"><label for="dt-date">'+(date?'日期':'看其他日期')+'</label><input id="dt-date" type="date" max="'+today()+'" value="'+esc(date||'')+'"></div>'+(date?'<button class="link" data-day-zone>'+icon('arrow')+'回到最近 '+DAY_ZONE_DAYS+' 天</button>':'')
 +'<div class="sheet-actions"><button class="primary buy" data-day-new="buy" data-date="'+esc(date||today())+'">記沖買</button><button class="primary sell" data-day-new="sell" data-date="'+esc(date||today())+'">記沖賣</button></div>'
 +(days.length?(date?'':'<p class="hint">列出最近 '+DAY_ZONE_DAYS+' 個有當沖的日子，方便處理沒沖掉的部分。</p>')+days.map(d=>dayTradeDay(d,!date)).join(''):'<div class="empty">'+(date?esc(slash(date))+'沒有當沖交易':'最近沒有當沖交易')+'</div>')
 +'<p class="hint">損益已扣手續費與交易稅。'+(state.account==='all'?'':'只顯示目前選的帳戶。')+'</p>');}
function dayTradeDay(day,heading){const list=selected(state.trades).filter(t=>t.dayTrade&&t.date===day).sort((a,b)=>(a.time||'').localeCompare(b.time||'')||a.recorded.localeCompare(b.recorded));
 if(!list.length)return '<div class="empty">'+esc(slash(day))+'沒有當沖交易</div>';
 const all=Object.values(state.matches).flat().filter(m=>m.dayTrade),offBuy=t=>all.filter(m=>m.buy===t.id).reduce((n,m)=>n+m.qty,0),dayPnl=t=>(state.matches[t.id]||[]).filter(m=>m.dayTrade).reduce((n,m)=>n+m.profit,0);
 const groups=new Map();list.forEach(t=>{const k=t.account+'|'+t.code;if(!groups.has(k))groups.set(k,[]);groups.get(k).push(t);});
 const sum=(rows,f)=>rows.reduce((n,t)=>n+f(t),0),buys=list.filter(t=>t.type==='buy'),sells=list.filter(t=>t.type==='sell');
 const pnl=sum(sells,dayPnl),off=sum(sells,t=>t.dayOffset||0),buyRest=sum(buys,t=>t.qty-offBuy(t)),sellRest=sum(sells,t=>t.qty-(t.dayOffset||0));
 const block=rows=>{const b=rows.filter(t=>t.type==='buy'),s=rows.filter(t=>t.type==='sell'),o=sum(s,t=>t.dayOffset||0),br=sum(b,t=>t.qty-offBuy(t)),sr=sum(s,t=>t.qty-(t.dayOffset||0)),p=sum(s,dayPnl);
  return '<h3 class="mini-heading">'+esc(stockName(rows[0].code))+' <span class="code">'+esc(ticker(rows[0].code))+'</span> · '+esc(accountName(rows[0].account))+'</h3><p class="hint">沖買 '+fmt(sum(b,t=>t.qty))+' 股、沖賣 '+fmt(sum(s,t=>t.qty))+' 股；已沖 '+fmt(o)+' 股，損益 <span class="'+tone(p)+'">'+signed(Math.round(p))+'</span>'+(br?'；沖買剩 '+fmt(br)+' 股留庫存':'')+(sr?'；<span class="warn">沖賣剩 '+fmt(sr)+' 股</span>，點那筆沖賣可配對庫存或轉借自己的券':'')+'。</p><div class="list">'+rows.map(t=>tradeRow(t,false)).join('')+'</div>';};
 return (heading?'<h2 class="day-zone-date">'+(day===today()?'今天 · ':'')+esc(slash(day))+(sellRest?' <span class="warn">沖賣剩 '+fmt(sellRest)+' 股</span>':'')+'</h2>':'')
 +'<dl class="definition"><div><dt>沖買／沖賣</dt><dd>'+fmt(sum(buys,t=>t.qty))+' / '+fmt(sum(sells,t=>t.qty))+' 股</dd></div><div><dt>已沖掉</dt><dd>'+fmt(off)+' 股</dd></div><div><dt>當沖損益</dt><dd class="'+tone(pnl)+'">'+signed(Math.round(pnl))+'</dd></div><div><dt>沒沖掉</dt><dd>'+(buyRest||sellRest?(buyRest?'沖買 '+fmt(buyRest)+' 股（留庫存）':'')+(buyRest&&sellRest?'、':'')+(sellRest?'沖賣 '+fmt(sellRest)+' 股':''):'沒有，全部沖掉')+'</dd></div></dl>'+[...groups.values()].map(block).join('');}
// 當沖 sell rest → 借自己的券: pick the own lots to lend from, in tick order (like a 借券賣出).
function dayBorrowSheet(id){const t=state.trades.find(x=>x.id===id);if(!t)return;let v;try{v=client.dayTradeBorrowOptions(id);}catch(e){return toast(errorText(e));}if(!v)return;
 sheet('轉成借自己的券','<form id="day-borrow-form" data-id="'+esc(t.id)+'" data-rest="'+v.rest+'"><div id="form-error" role="alert"></div><p class="notice">'+esc(slash(t.date))+' 當沖賣出 '+esc(stockName(t.code))+' '+fmt(t.qty)+' 股 × '+fmt(t.price)+'，當天沖掉 '+fmt(v.offset)+' 股，剩 '+fmt(v.rest)+' 股。</p>'+(v.options.length?'<fieldset class="lots buy-picks"><legend>從哪幾批庫存借出 · 依勾選順序扣除</legend>'+v.options.map(o=>'<label class="lot"><input type="checkbox" name="lend" value="'+esc(o.value)+'" data-shares="'+o.shares+'"><i class="rank" aria-hidden="true"></i><span><b class="qp">'+fmt(o.shares)+' 股 × '+fmt(o.price)+'</b><small>'+esc(short(o.date))+' 買 · 可借</small></span><em></em></label>').join('')+'<p class="hint" id="lend-summary"></p></fieldset>':'<p class="hint">成交日期前這個帳戶沒有可借出的庫存。</p>')+'<p class="hint">存檔後這筆當沖賣出只留沖掉的 '+fmt(v.offset)+' 股，剩下的 '+fmt(v.rest)+' 股另記成一筆借券賣出（同價格、同日期，手續費和交易稅依股數拆開），不再列入買回計畫，之後用「借券回補」買回。</p><div class="sticky-submit"><button class="primary wide sell" type="submit"'+(v.options.length?'':' disabled')+'>轉成借券賣出</button></div></form>');}
function lendIds(f){const on=Array.from(f.querySelectorAll('[name="lend"]:checked')).map(x=>x.value),order=String(f.dataset.order||'').split(',').filter(id=>on.includes(id));return order.concat(on.filter(id=>!order.includes(id)));}
function updateDayBorrow(f){const ids=lendIds(f),inputs=Array.from(f.querySelectorAll('[name="lend"]'));let left=Number(f.dataset.rest)||0;
 inputs.forEach(x=>{const l=x.closest('.lot');l.classList.toggle('picked',x.checked);l.querySelector('.rank').textContent=x.checked&&ids.length>1?ids.indexOf(x.value)+1:'';l.querySelector('em').textContent='';});
 ids.forEach(id=>{const x=inputs.find(y=>y.value===id);if(!x)return;const use=Math.max(0,Math.min(Number(x.dataset.shares),left));left-=use;x.closest('.lot').querySelector('em').textContent=use?'借 '+fmt(use)+' 股':'不扣';});
 const box=$('#lend-summary');if(box)box.innerHTML=ids.length&&left>0?'<span class="warn">勾選的庫存還差 '+fmt(left)+' 股</span>':'';}
// 當沖 pick list: a day-trade sell ticks same-day day-trade buys, a day-trade buy ticks same-day day-trade sells (tick order; none: time order).
function renderDayPicks(f,d){const sell=d.type==='sell',items=client.dayTradeOptions(d),old=state.trades.find(t=>t.id===d.id),was=(old?.dayPicks||'').split(',').filter(id=>items.some(b=>b.id===id)),word=sell?'當沖買進':'當沖賣出';f.dataset.dayOrder=was.join(',');
 $('#sell-options').innerHTML=(items.length?'<fieldset class="lots buy-picks day-picks"><legend>要沖哪幾筆'+word+' · 依勾選順序（可不勾）</legend>'+items.map(b=>'<label class="lot"><input type="checkbox" name="dayPick" value="'+esc(b.id)+'" data-shares="'+b.free+'" '+(was.includes(b.id)?'checked':'')+'><i class="rank" aria-hidden="true"></i><span><b class="qp">'+fmt(b.qty)+' 股 × '+fmt(b.price)+'</b><small>'+(b.time?esc(b.time)+' ':'')+word+' · 目前可沖 '+fmt(b.free)+' 股</small></span><em></em></label>').join('')+'<p class="hint" id="day-summary"></p></fieldset>':'<p class="hint">這天這檔還沒有'+word+(sell?'；之後記的當沖買進會照成交時間自動沖掉。':'；沒沖掉的股數會留在庫存。')+'</p>')+'<p class="hint">沒勾就照成交時間先後沖；有勾的只沖勾的，'+(sell?'沒沖掉的股數才扣庫存（不用先選庫存）。':'沒沖掉的股數留在庫存。')+'</p>';}
function updateDayPicks(f,d){const sell=d.type==='sell',ids=dayPickIds(f),inputs=Array.from(f.querySelectorAll('[name="dayPick"]'));let left=Number(d.qty)||0;
 inputs.forEach(x=>{const l=x.closest('.lot');l.classList.toggle('picked',x.checked);l.querySelector('.rank').textContent=x.checked&&ids.length>1?ids.indexOf(x.value)+1:'';l.querySelector('em').textContent='';});
 ids.forEach(id=>{const x=inputs.find(y=>y.value===id);if(!x)return;const use=Math.max(0,Math.min(Number(x.dataset.shares),left));left-=use;x.closest('.lot').querySelector('em').textContent=use?'沖 '+fmt(use)+' 股':'不沖';});
 const box=$('#day-summary');if(box)box.textContent=ids.length?(left>0?'勾選的沖掉 '+fmt((Number(d.qty)||0)-left)+' 股，其餘 '+fmt(left)+(sell?' 股扣庫存並列入買回計畫。':' 股留在庫存。'):'全部由勾選的'+(sell?'當沖買進':'當沖賣出')+'沖掉。'):'';}
// 當沖 trades ticked on a day-trade trade, in tick order.
function dayPickIds(f){const on=Array.from(f.querySelectorAll('[name="dayPick"]:checked')).map(x=>x.value),order=String(f.dataset.dayOrder||'').split(',').filter(id=>on.includes(id));return order.concat(on.filter(id=>!order.includes(id)));}
function pickedIds(f,name){const on=Array.from(f.querySelectorAll('[name="'+name+'"]:checked')).map(x=>x.value),order=String(f.elements.pickOrder?.value||'').split(',').filter(id=>on.includes(id));return order.concat(on.filter(id=>!order.includes(id))).join(',');}
// Lots a sell takes from. A borrow sell lends from them in the order they were ticked (untouched: highest price first, the list order).
function sourceIds(f){const on=Array.from(f.querySelectorAll('[name="source"]:checked')).map(x=>x.value);if(f.elements.borrow?.value!=='sell')return on;const order=String(f.dataset.srcOrder||'').split(',').filter(id=>on.includes(id));return order.concat(on.filter(id=>!order.includes(id)));}

function reload(){loading=true;authError='';if(!state)render();return client.reload().then(next=>{setState(next);closeSheet(false);render();toast('已載入最新雲端帳本');}).finally(()=>{loading=false;});}

async function click(b){
 if(b.hasAttribute('data-close'))return closeSheet();
 if(b.hasAttribute('data-dismiss-sync')){$('#sync-error').hidden=true;$('#sync-error').innerHTML='';return;}
 if(b.hasAttribute('data-login')||b.hasAttribute('data-login-redirect')){if(!client)throw new Error('Firebase 尚未連接，請重新整理後再試。');if(identity)return reload();return client.signIn(b.hasAttribute('data-login-redirect'));}
 if(!state)return;
 // While the ledger saved on this phone is shown and the cloud check is still running, only switching pages works.
 if(cachedUid&&!b.dataset.page){toast('正在載入最新的雲端帳本，請稍候幾秒。');return;}
 if(b.hasAttribute('data-native-settings'))return accountSecuritySheet();
 if(b.hasAttribute('data-native-reauth')||b.hasAttribute('data-native-reauth-redirect')){b.disabled=true;try{await client.nativeAuth.reauthenticate(b.hasAttribute('data-native-reauth-redirect'));if(b.isConnected)return accountSecuritySheet();}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-native-reset')){b.disabled=true;try{await client.nativeAuth.requestPasswordReset();toast('已要求 Firebase 寄送密碼重設信，請自行到信箱完成');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.dataset.page)return go(b.dataset.page);
 if(b.id==='account-switch'||b.hasAttribute('data-scope')||b.hasAttribute('data-accounts')||b.hasAttribute('data-portfolios'))return scopeSheet();
 if(b.dataset.account){setState(client.select(state.portfolioId,b.dataset.account));resetLiveBenchmarkState(true);closeSheet(false);return render();}
 if(b.dataset.portfolio){setState(client.select(b.dataset.portfolio));resetLiveBenchmarkState(false);closeSheet(false);inventoryTab='held';return render();}
 if(b.dataset.trade)return tradeDetail(b.dataset.trade);
 if(b.dataset.new)return form(b.dataset.new,b.dataset.code||'','',{borrow:b.dataset.borrow||''});
 if(b.dataset.formType)return form(b.dataset.formType,'','',{...formSnapshot($('#trade-form')),fee:'',tax:''});
 if(b.dataset.buyKind)return form('buy','','',{...formSnapshot($('#trade-form')),buyKind:b.dataset.buyKind,qty:'',price:'',fee:'',tax:''});
 if(b.hasAttribute('data-sell-kind'))return form('sell','','',{...formSnapshot($('#trade-form')),borrow:b.dataset.sellKind,fee:'',tax:''});
 if(b.dataset.period){period=b.dataset.period;return render();}
 if(b.dataset.type){tradeType=b.dataset.type;return renderTradeResults();}
 if(b.dataset.reconTab){reconTab=b.dataset.reconTab;return render();}
 if(b.dataset.inventoryTab){inventoryTab=b.dataset.inventoryTab;return render();}
 if(b.hasAttribute('data-rebuy-code')){rebuyCode=b.dataset.rebuyCode;return render();}
 if(b.hasAttribute('data-show-rebuy')){inventoryTab='rebuy';return go('inventory');}
 if(b.dataset.stock)return inventoryDetail(b.dataset.stock);
 if(b.dataset.rebuy)return rebuy(b.dataset.rebuy);
 if(b.dataset.reconReview)return reconReview(b.dataset.reconReview);
 if(b.dataset.acceptRecon){b.disabled=true;try{setState(await client.commit({kind:'acceptReconciliation',key:b.dataset.acceptRecon}));closeSheet(false);render();toast('已儲存對帳接受紀錄');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-report'))return report();
 if(b.dataset.reportTab){reportTab=b.dataset.reportTab;return render();}
 if(b.hasAttribute('data-live-benchmark-refresh')){const r=client.report(state.account);if(!r.empty)fetchReportLiveQuotes(r.model.benchmark,{force:true,scopeKey:reportScopeKey(r.model.benchmark)});return;}
 if(b.hasAttribute('data-live-benchmark-save'))return saveReportLiveQuotes(b);
 if(b.dataset.simPct!==undefined){simChangePct=Number(b.dataset.simPct)||0;return updateBenchmarkSim();}
 if(b.hasAttribute('data-sim-reset')){simChangePct=0;return updateBenchmarkSim();}
 if(b.dataset.simMode){simMode=b.dataset.simMode==='equity_linked'?'equity_linked':'conservative';return updateBenchmarkSim();}
 if(b.hasAttribute('data-backfill'))return backfillBenchmarks(b);
 if(b.hasAttribute('data-export-pdf'))return exportPdf();
 if(b.hasAttribute('data-export-xls'))return exportXls();
 if(b.hasAttribute('data-email-report'))return emailReport();
 if(b.hasAttribute('data-backups')){driveStatus=null;return backupSheet();}
 if(b.hasAttribute('data-backup-download')){b.disabled=true;try{await downloadBackup();toast('已下載可驗證的 JSON 備份檔');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-backup-restore')){const input=$('#restore-file');if(input){input.value='';input.click();}return;}
 if(b.hasAttribute('data-restore-safety')){b.disabled=true;try{await downloadBackup('PRE_RESTORE');b.textContent='已下載安全備份（可再下載一次）';const ok=$('#restore-ok');if(ok)ok.disabled=false;}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-confirm-restore')){if(!$('#restore-ok')?.checked)return;const info=pendingRestore;if(!info)return;b.disabled=true;b.textContent='正在還原…';try{setState(await client.commit({kind:'restoreBackup',state:info.state,createdAt:info.createdAt,source:info.source},{wait:true}));pendingRestore=null;closeSheet(false);render();toast('已建立安全備份並完成還原');}finally{if(b.isConnected){b.disabled=false;b.textContent='2. 還原';}}return;}
 if(b.hasAttribute('data-drive-connect')){b.disabled=true;try{const r=await client.driveConnect();if(!r?.url)throw new Error('無法建立 Google Drive 授權連結。');const w=window.open(r.url,'_blank');if(!w)window.location.assign(r.url);else{w.opener=null;driveStatus=null;closeSheet(false);toast('請在新視窗完成授權，回來後再開啟「資料備份」確認');}}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-drive-run')){b.disabled=true;b.textContent='正在備份…';try{const r=await client.driveRunNow();driveStatus=await client.driveStatus();backupSheet();toast('Google Drive 備份完成'+(r?.fileName?'：'+r.fileName:''));}finally{if(b.isConnected){b.disabled=false;b.textContent='立即備份';}}return;}
 if(b.hasAttribute('data-drive-folder')){if(driveStatus?.folderId)window.open('https://drive.google.com/drive/folders/'+encodeURIComponent(driveStatus.folderId),'_blank','noopener');return;}
 if(b.hasAttribute('data-drive-disconnect'))return sheet('解除 Google Drive 連結','<p class="notice">解除後每日自動備份會停止，已經在 Drive 的備份檔不會刪除。</p><div class="sheet-actions"><button class="secondary" data-backups>取消</button><button class="danger" data-confirm-drive-disconnect>解除連結</button></div>');
 if(b.hasAttribute('data-confirm-drive-disconnect')){b.disabled=true;try{await client.driveDisconnect();driveStatus=null;backupSheet();toast('已解除 Google Drive 連結');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-cash'))return sheet('現金餘額','<dl class="definition">'+accounts.filter(a=>a.id!=='all').map(a=>'<div><dt>'+esc(a.full)+'</dt><dd>'+money(state.cash[a.id]||0)+'</dd></div>').join('')+'</dl><div class="cash-row"><button data-new-cash="deposit">入金</button><button data-new-cash="withdraw">出金</button><button data-new-cash="dividend">股息／利息</button></div><button class="secondary wide" style="margin-top:10px" data-calibrate>校準餘額（輸入券商實際餘額）</button>');
 if(b.hasAttribute('data-calibrate'))return calibrateForm();
 if(b.hasAttribute('data-reload'))return reload();
 if(b.hasAttribute('data-backup'))return sheet('連線與儲存狀態','<dl class="definition"><div><dt>Google 帳號</dt><dd>'+esc(state.user.email)+'</dd></div><div><dt>雲端帳本</dt><dd>'+esc(client.namespace)+'</dd></div><div><dt>上次載入／儲存</dt><dd>'+esc(stamp(state.updatedAt))+'</dd></div><div><dt>資料寫入</dt><dd>A、B 共用正式資料</dd></div></dl><button class="primary wide" data-reload>重新載入最新資料</button>');
 if(b.hasAttribute('data-original'))return sheet('原本的完整功能','<p class="notice">A 版的功能都已經可以在 B 版使用。切換完成前 A 版仍可開啟；請不要同時在 A、B 修改。</p><a class="primary wide" style="display:block;text-align:center;text-decoration:none" href="https://jackstock-ed2d2.web.app" target="_blank" rel="noopener">開啟 A 版</a>');
 if(b.hasAttribute('data-logout')){resetLiveBenchmarkState(false);await client.idle();return client.signOut();}
 if(b.dataset.edit){const t=state.trades.find(x=>x.id===b.dataset.edit);return t.cash?cashForm(t.type,t.id):form(t.type,t.code,t.id);}
 if(b.dataset.newCash)return cashForm(b.dataset.newCash);
 if(b.dataset.cashType)return cashForm(b.dataset.cashType,'',cashSnapshot($('#cash-form')));
 if(b.hasAttribute('data-refresh-quotes'))return refreshQuotes(b);
 if(b.dataset.rebuyBuy)return form('buy','','',{rebuyIds:b.dataset.rebuyBuy});
 if(b.dataset.cycle)return cycleSheet(b.dataset.cycle);
 if(b.dataset.cycleBuy)return form('buy','','',{cycle:b.dataset.cycleBuy});
 if(b.dataset.matchEdit)return matchSheet(b.dataset.matchEdit);
 if(b.dataset.dayBorrow)return dayBorrowSheet(b.dataset.dayBorrow);
 if(b.hasAttribute('data-day-zone'))return dayTradeSheet();
 if(b.dataset.dayNew)return form(b.dataset.dayNew,'','',b.dataset.dayNew==='buy'?{buyKind:'day',date:b.dataset.date}:{borrow:'day',date:b.dataset.date});
 if(b.dataset.exchange)return exchangeSheet(b.dataset.exchange);
 if(b.hasAttribute('data-new-security')){const f=$('#trade-form');return securitySheet(f?{type:f.elements.type.value,...formSnapshot(f)}:null);}
 if(b.hasAttribute('data-stocks'))return stockListSheet();
 if(b.hasAttribute('data-import'))return importSheet();
 if(b.hasAttribute('data-drive-setup'))return driveSetupSheet();
 if(b.hasAttribute('data-drive-find'))return driveFind(b);
 if(b.dataset.driveImport)return driveImport([b.dataset.driveImport],b);
 if(b.hasAttribute('data-drive-import-all'))return driveImport((driveFound||[]).map(r=>r.account),b);
 if(b.hasAttribute('data-batches'))return batchesSheet();
 if(b.hasAttribute('data-new-template'))return templateForm();
 if(b.dataset.reconFill){const l=state.reconciliation.find(x=>x.key===b.dataset.reconFill);if(!l)return;return form(l.side==='SELL'?'sell':'buy',l.securityId,'',{account:l.brokerAccountId,code:l.securityId,date:l.tradeDate,qty:l.allocatedShares,price:l.price,fee:l.allocatedFee,tax:l.allocatedTax,note:'依券商對帳單補記'});}
 if(b.hasAttribute('data-remove-dupes')){const ids=issues().flatMap(l=>(l.duplicates||[]).map(d=>d.id));if(!ids.length)return;return sheet('移除重複的券商紀錄','<p class="notice">移除 '+ids.length+' 筆重複匯入的券商成交紀錄？每一筆都保留最早匯入的那一份；帳本交易和庫存不變，只會重新對帳。</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-remove-dupes>移除重複</button></div>');}
 if(b.hasAttribute('data-confirm-remove-dupes')){b.disabled=true;try{const ids=issues().flatMap(l=>(l.duplicates||[]).map(d=>d.id)),before=issues().length;setState(await client.commit({kind:'removeDuplicateExecutions',ids}));closeSheet(false);render();toast('已移除 '+ids.length+' 筆重複的券商紀錄；對帳異常 '+before+' → '+issues().length+' 筆');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.hasAttribute('data-accept-all')){const keys=acceptable().map(l=>l.key);return sheet('全部採用券商金額','<p class="notice">把 '+keys.length+' 筆費稅或金額差異都改用券商的金額？和 A 版的「採用券商金額」相同，成本、現金及報表會重新計算。</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="primary" data-confirm-accept-all>全部採用</button></div>');}
 if(b.hasAttribute('data-confirm-accept-all')){b.disabled=true;try{const keys=acceptable().map(l=>l.key);setState(await client.commit({kind:'acceptReconciliation',keys}));closeSheet(false);render();toast('已採用 '+keys.length+' 筆券商金額');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.dataset.editSecurity)return securitySheet(null,b.dataset.editSecurity);
 if(b.hasAttribute('data-transfers'))return transfersSheet();
 if(b.hasAttribute('data-transfer'))return transferForm(b.dataset.transfer);
 if(b.hasAttribute('data-positions'))return positionsSheet();
 if(b.hasAttribute('data-position'))return positionForm(b.dataset.position);
 if(b.hasAttribute('data-structure'))return structureSheet();
 if(b.hasAttribute('data-portfolio-edit'))return portfolioForm(b.dataset.portfolioEdit);
 if(b.hasAttribute('data-account-edit'))return accountForm(b.dataset.accountEdit);
 if(b.hasAttribute('data-fees'))return feesSheet();
 for(const [attr,kind,label] of [['deleteBatch','deleteImportBatch','匯入批次'],['deleteTemplate','deleteTemplate','匯入模板'],['deleteTransfer','deleteCashTransfer','現金轉帳'],['deletePosition','deletePositionTransfer','股票轉戶'],['deleteAccount','deleteBrokerAccount','券商帳戶'],['deleteSecurity','deleteSecurity','股票']]){
  if(b.dataset[attr]){const id=b.dataset[attr];return sheet('刪除'+label,'<p class="notice">確認刪除這筆'+label+'？A、B 都會一起改變。</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-op="'+kind+'" data-id="'+esc(id)+'">確認刪除</button></div>');}
 }
 if(b.dataset.confirmOp){b.disabled=true;try{setState(await client.commit({kind:b.dataset.confirmOp,id:b.dataset.id}));closeSheet(false);render();toast('已刪除');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.dataset.deleteExchange){const x=state.exchanges.find(y=>y.id===b.dataset.deleteExchange);if(!x)return;return sheet('撤銷成本交換','<p class="notice">撤銷 '+esc(slash(x.date))+' '+esc(stockName(x.code))+' '+fmt(x.shares)+' 股的成本交換？外部換入與對應的成本分配都會撤銷，原本的買進交易不受影響。</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-delete-exchange="'+esc(x.id)+'">確認撤銷</button></div>');}
 if(b.dataset.confirmDeleteExchange){b.disabled=true;try{setState(await client.commit({kind:'deleteCostExchange',id:b.dataset.confirmDeleteExchange}));closeSheet(false);render();toast('成本交換已撤銷，庫存成本已重算');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.dataset.rebuyClose)return rebuyCloseSheet(b.dataset.rebuyClose);
 if(b.dataset.confirmRebuyClose){b.disabled=true;try{setState(await client.commit({kind:'closeRebuy',sellIds:[b.dataset.confirmRebuyClose]}));closeSheet(false);render();toast('買回計畫已結案');}finally{if(b.isConnected)b.disabled=false;}return;}
 if(b.dataset.delete){const t=state.trades.find(x=>x.id===b.dataset.delete);return sheet('刪除共用交易','<p class="notice">確認刪除 '+(t.cash?esc(slash(t.date))+' '+money(Math.abs(t.net))+' 的'+CASH_NAMES[t.type]:esc(stockName(t.code))+' '+fmt(t.qty)+' 股的'+(t.type==='buy'?'買進':'賣出'))+'？<br>A、B 的現金與庫存都會改變。'+(()=>{const n=state.exchanges.filter(x=>x.source===t.id||x.targets.some(y=>y.id===t.id)).length;return n?'<br>同時撤銷 '+n+' 筆相關成本交換。':'';})()+'</p><div class="sheet-actions"><button class="secondary" data-close>取消</button><button class="danger" data-confirm-delete="'+esc(t.id)+'">刪除這筆交易</button></div>');}
 if(b.dataset.confirmDelete){b.disabled=true;try{setState(await client.commit({kind:'deleteTransaction',id:b.dataset.confirmDelete}));closeSheet(false);render();toast('已刪除共用交易');}finally{if(b.isConnected)b.disabled=false;}}
}
document.addEventListener('keydown',e=>{if(!$('#sheets').firstChild)return;if(e.key==='Escape')closeSheet();if(e.key==='Tab'){const focusables=Array.from($('.sheet').querySelectorAll('a[href],button:not(:disabled),input:not([type=hidden]),select,textarea,summary')).filter(x=>x.getClientRects().length>0);const first=focusables[0],last=focusables.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}});
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b){if(e.target.classList.contains('overlay'))closeSheet();return;}Promise.resolve(click(b)).catch(error=>{const msg=errorText(error);if(!state){authError=msg;loading=false;render();}else toast(msg);});});
// Search re-renders only the results, and waits while an IME (注音/倉頡) is composing.
function renderTradeResults(){const box=$('#trade-results');if(box)box.innerHTML=tradeResults();else render();}
document.addEventListener('compositionstart',e=>{if(e.target.id==='trade-search')composing=true;});
document.addEventListener('compositionend',e=>{if(e.target.id==='trade-search'){composing=false;query=e.target.value;renderTradeResults();}});
document.addEventListener('input',e=>{if(e.target.id==='sim-range'){simChangePct=Number(e.target.value)||0;return updateBenchmarkSim();}if(e.target.id==='trade-search'){if(composing||e.isComposing)return;query=e.target.value;return renderTradeResults();}if(e.target.closest('#calibrate-form'))return updateCalibratePreview();if(e.target.closest('#exchange-form'))return updateExchangePreview();if(e.target.closest('#trade-form')){if(e.target.id==='f-qty')e.target.form.dataset.qtyTouched='1';if(e.target.id==='f-price')e.target.form.dataset.priceTouched='1';if(e.target.name==='source')e.target.form.dataset.lotsTouched='1';}if(e.target.closest('#trade-form'))updateEstimate(['f-date','f-account'].includes(e.target.id));});
document.addEventListener('change',e=>{if(e.target.id==='c-account')updateCashHint();if(e.target.id==='k-account')updateCalibratePreview();if(e.target.id==='restore-ok'){const r=$('[data-confirm-restore]');if(r)r.disabled=!e.target.checked;return;}if(e.target.id==='restore-file'&&e.target.files[0])return chooseRestore(e.target.files[0]).catch(error=>toast('無法還原：'+errorText(error)));if(e.target.id==='fe-broker')return feesSheet(e.target.value);
 const x=e.target.closest('#exchange-form');if(x){if(e.target.id==='x-source')return exchangeSheet(x.dataset.code,exchangeFields(x));return updateExchangePreview();}
 if(e.target.id==='dt-date')return dayTradeSheet(e.target.value);
 const lf=e.target.closest('#day-borrow-form');if(lf&&e.target.name==='lend'){const ids=lendIds(lf).filter(id=>id!==e.target.value);if(e.target.checked)ids.push(e.target.value);lf.dataset.order=ids.join(',');return updateDayBorrow(lf);}
 const f=e.target.closest('#trade-form');if(!f)return;
 // Picks update in place (order, shares taken); account or stock changes reload the targets.
 if(['rebuyPick','cyclePick'].includes(e.target.name)){const o=f.elements.pickOrder,ids=o.value.split(',').filter(id=>id&&id!==e.target.value);if(e.target.checked)ids.push(e.target.value);o.value=ids.join(',');}
 if(['rebuyPick','cyclePick'].includes(e.target.name)){syncPicks(f);return updateEstimate();}
 if(e.target.name==='dayPick'){const ids=dayPickIds(f).filter(id=>id!==e.target.value);if(e.target.checked)ids.push(e.target.value);f.dataset.dayOrder=ids.join(',');return updateEstimate();}
 if(['f-account','f-stock'].includes(e.target.id)&&['rebuy','cycle'].includes(f.elements.buyKind.value))return form('buy',e.target.id==='f-stock'?e.target.value:'','',{...formSnapshot(f),qty:'',price:''});
 if(e.target.name==='source'){const ids=sourceIds(f).filter(id=>id!==e.target.value);if(e.target.checked)ids.push(e.target.value);f.dataset.srcOrder=ids.join(',');f.dataset.lotsTouched='1';}
 if(e.target.id==='f-account'&&f.elements.type.value==='sell'&&!f.dataset.editId)return form('sell','','',{...formSnapshot(f),account:e.target.value});
 if(e.target.id==='f-stock'){const q=stocks[e.target.value]?.price;if(q!=null&&!f.dataset.editId)f.elements.price.value=q;f.dataset.lotsTouched=f.dataset.editId?'1':'';}
 if(['f-date','f-stock'].includes(e.target.id)&&!f.dataset.editId)f.dataset.lotsTouched='';
 updateEstimate(['f-date','f-stock','f-account'].includes(e.target.id));});
document.addEventListener('submit',e=>{if(e.target.id==='email-login-form'){e.preventDefault();submitEmailLogin(e.target);}if(e.target.id==='native-password-form'){e.preventDefault();submitNativePassword(e.target);}if(e.target.id==='trade-form'){e.preventDefault();submitTrade(e.target);}if(e.target.id==='cash-form'){e.preventDefault();submitCash(e.target);}if(e.target.id==='calibrate-form'){e.preventDefault();submitCalibrate(e.target);}
 if(e.target.id==='day-borrow-form'){e.preventDefault();const f=e.target;submitForm(f,{kind:'dayTradeToBorrow',id:f.dataset.id,sources:lendIds(f).join(',')},()=>toast('沒沖掉的股數已轉成借券賣出'));}
 if(e.target.id==='match-form'){e.preventDefault();const f=e.target;submitForm(f,{kind:'updateMatch',id:f.dataset.id,sources:Array.from(f.querySelectorAll('[name="source"]:checked')).map(x=>x.value).join(','),shares:f.elements.shares.value},()=>toast('配對已更新並重算'));}
 if(e.target.id==='exchange-form'){e.preventDefault();const f=e.target;submitForm(f,{kind:'createCostExchange',fields:exchangeFields(f)},()=>toast('成本交換已儲存'));}
 if(e.target.id==='import-form'){e.preventDefault();submitImport(e.target);}
 if(e.target.id==='drive-setup-form'){e.preventDefault();submitDriveSetup(e.target).catch(error=>toast(errorText(error)));}
 if(e.target.id==='template-form'){e.preventDefault();const f=e.target;submitForm(f,{kind:'createTemplate',fields:Object.fromEntries(new FormData(f))},()=>toast('匯入模板已新增'));}
 const formOps={'transfer-form':['upsertCashTransfer','現金轉帳已儲存'],'position-form':['upsertPositionTransfer','股票轉戶已儲存'],'portfolio-form':['upsertPortfolio','投資帳本已儲存'],'account-form':['upsertBrokerAccount','券商帳戶已儲存'],'fee-form':['saveBrokerFees','券商費率已儲存'],'settings-form':['saveSettings','帳本設定已儲存']}[e.target.id];
 if(formOps){e.preventDefault();const f=e.target,fields=Object.fromEntries(new FormData(f));if(f.id==='account-form'){fields.isDefault=!!f.elements.isDefault.checked;if(f.elements.active)fields.active=!!f.elements.active.checked;}submitForm(f,{kind:formOps[0],id:f.dataset.editId||undefined,fields},()=>toast(formOps[1]));}
 if(e.target.id==='create-ledger-form'){e.preventDefault();const f=e.target,b=f.querySelector('[type="submit"]');b.disabled=true;b.textContent='正在建立…';client.createLedger({...Object.fromEntries(new FormData(f)),namespace:lastNamespace}).then(next=>{setState(next);noLedger=false;authError='';page='home';render();toast('新帳本已建立');}).catch(error=>{const box=f.querySelector('#form-error');if(box)box.innerHTML='<div class="error">'+esc(errorText(error))+'</div>';}).finally(()=>{if(b.isConnected){b.disabled=false;b.textContent='建立新帳本';}});}
 if(e.target.id==='security-form'&&e.target.dataset.editId){e.preventDefault();const f=e.target;submitForm(f,{kind:'updateSecurity',id:f.dataset.editId,fields:Object.fromEntries(new FormData(f))},()=>toast('股票已更新'));}
 else if(e.target.id==='security-form'){e.preventDefault();const f=e.target,fields=Object.fromEntries(new FormData(f)),back=returnForm;submitForm(f,{kind:'createSecurity',fields},next=>{const code=Object.keys(next.stocks).find(k=>next.stocks[k].symbol===String(fields.symbol).trim().toUpperCase());toast('已新增 '+String(fields.symbol).trim().toUpperCase());if(back)form(back.type||'buy','','',{...back,code,price:''});});}if(e.target.id==='namespace-form'){e.preventDefault();const namespace=new FormData(e.target).get('namespace');if(!identity){authError='請先登入原有帳號。';return render();}loading=true;lastNamespace=namespace;client.reload({namespace}).then(next=>{setState(next);authError='';noLedger=false;render();}).catch(error=>{authError=errorText(error);noLedger=missingLedger(error);render();}).finally(()=>{loading=false;render();});}});
render();loading=true;render();
// Show the ledger this phone last loaded right away (before Firebase has loaded), then replace it with the cloud version.
let cachedUid='';
function showCached(on){if(!on)cachedUid='';const badge=$('#sync-status');badge.textContent=on?'載入最新資料…':'同步中…';badge.hidden=!on&&!client?.syncing;}
cachedLedgerView().then(c=>{if(!c||state||(authEpoch&&(!loading||identity?.uid!==c.uid)))return;cachedUid=c.uid;setState(c.model);page='home';showCached(true);render();}).catch(()=>{});
createLedgerClient(window.stockLedgerFirebaseConfig,{onSyncChange:syncChanged,onAuthChange:async(user,api,error)=>{
const ticket=++authEpoch,keep=!!user&&!error&&!!state&&cachedUid===user.uid;client=api;identity=user;$('#sync-error').hidden=true;
if(!keep){state=null;cachedUid='';resetLiveBenchmarkState(false);}showCached(keep);loading=!!user;authError=error?errorText(error):'';if(!keep)closeSheet(false);render();
noLedger=false;lastNamespace='';if(user&&!error){try{const next=await api.reload();if(ticket===authEpoch){setState(next);if(!keep)page='home';authError='';}}catch(e){if(ticket===authEpoch){state=null;authError=errorText(e);noLedger=missingLedger(e);}}finally{if(ticket===authEpoch){showCached(false);loading=false;render();}}}else{loading=false;render();}
}}).then(api=>{client=api;loading=false;if(!state)render();}).catch(error=>{authError=errorText(error);loading=false;render();});


})();

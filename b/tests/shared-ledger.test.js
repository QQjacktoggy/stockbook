globalThis.__stockbookFreezeEvaluations=true; // evaluated ledgers are shared (model.js evaluate); any write to one fails a test
import test from 'node:test';
// Core transaction and SDK boundary tests use synthetic fixtures only.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {projectLedger,buildOperation,sellOptions,borrowOptions,dayTradeOptions,dayTradeBorrowOptions,exchangePreview,estimateCosts,starterLedger,taipeiToday,minimalLots,CATEGORIES,reportView,reportPdf,reportXls,missingBenchmarks,contentCount} from '../public/model.js';
import {mobileBackupEnvelope,mobileParseBackup,mobileExecutionChecksum} from '../public/legacy-engine.js';
import {parseFolderId,latestByAccount,listCsvFiles,downloadCsv,decodeCsv,DRIVE_SCOPE} from '../public/drive-import.js';
import {fetchQuote,benchmarkFor,yahooSymbolFor} from '../public/quotes.js';
import {applyLiveBenchmarkQuotes,benchmarkQuoteTargetIds,simulate0050Scenario} from '../public/benchmark-sim.js';
import {createLedgerClient,namespaceFor,compressLedger,decodeLedger,cachedLedgerView,SDK_FILES} from '../public/cloud-client.js';
const original=JSON.parse(readFileSync(new URL('./fixture.json',import.meta.url)));
const who={uid:'fake-uid',email:'review@example.test',emailVerified:true,displayName:'測試'};
const pid='review-p';
function fixture(){const raw=structuredClone(original);raw.extraUnknown={keep:true};raw.marketQuotes=[{portfolioId:pid,securityId:'sec-0050',price:110,quoteTime:'2026-10-01T02:00:00Z'}];return raw;}
function fields(overrides={}){return {type:'buy',account:'review-a',code:'sec-0050',date:taipeiToday(),time:'10:30',qty:10,price:100,fee:4,tax:0,note:'B 測試',category:'LONG_TERM',...overrides};}
function mockSdk(docs,user=who){
 const auth={currentUser:user};let writes=0;
 const clone=x=>structuredClone(x);
 const sdk=[
 {initializeApp:()=>({})},
 {getAuth:()=>auth,GoogleAuthProvider:class{setCustomParameters(){}},onAuthStateChanged(){},getRedirectResult:async()=>null,signInWithPopup:async()=>({user}),signInWithRedirect:async()=>{},signOut:async()=>{auth.currentUser=null;}},
 {getFirestore:()=>({}),doc:(_db,...p)=>p.join('/'),runTransaction:async(_db,fn)=>{
  const updates=[],deletes=[];let writing=false;
  const value=await fn({get:async key=>{assert.equal(writing,false,'All reads occur before writes');return {exists:()=>docs.has(key),data:()=>clone(docs.get(key))};},set:(key,data)=>{writing=true;updates.push([key,clone(data)]);},delete:key=>{writing=true;deletes.push(key);}});
  updates.forEach(([k,v])=>{docs.set(k,v);writes++;});deletes.forEach(k=>{docs.delete(k);writes++;});return value;
 }}];
 return {sdk,auth,get writes(){return writes;}};
}
const head='stockLedgers/'+namespaceFor(who.email);
test('Taipei day does not use UTC day',()=>assert.equal(taipeiToday(new Date('2026-09-30T17:00:00Z')),'2026-10-01'));
test('Projects legacy account cash, linked lots and unknown execution time',()=>{
 const raw=fixture(),before=JSON.stringify(raw),model=projectLedger(raw,who,pid);
 assert.equal(model.portfolioId,pid);assert.equal(model.trades.length,5);assert.equal(model.trades.filter(t=>t.cash).length,1);
 assert.ok(model.cash['review-a']>0);assert.ok(model.lots.some(l=>l.account==='review-a'));
 assert.equal(model.trades.find(t=>t.id==='demo-buy-a').time,'');
 assert.equal(JSON.stringify(raw),before,'Read projection must not mutate raw cloud payload');
});
test('Creates legacy-compatible trade, preserves unknown fields, records actual time',()=>{
 const raw=fixture(),next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields()});
 assert.deepEqual(next.extraUnknown,raw.extraUnknown);assert.equal(next.appTransactions.length,raw.appTransactions.length+1);
 const t=next.appTransactions.at(-1);assert.equal(t.tradeTime,'10:30');assert.equal(t.transactionType,'BUY');assert.equal(t.netAmount,-1004);
 assert.equal(next.auditLogs.at(-1).source,'MOBILE_B');
 assert.equal(raw.appTransactions.some(x=>x.tradeTime==='10:30'),false);
});
test('Sell selects original highest-cost eligible lots and rejects oversell',()=>{
 const raw=fixture(),options=sellOptions(raw,who,pid,fields({type:'sell'}));
 assert.ok(options.length);assert.ok(options.every(o=>o.date<=taipeiToday()));
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',qty:999999})}),/可賣/);
 const next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',qty:10})});
 assert.ok(next.appTransactions.at(-1).linkedBuyTransactionId);
 assert.equal(projectLedger(next,who,pid).lots.reduce((s,l)=>s+l.qty,0),projectLedger(raw,who,pid).lots.reduce((s,l)=>s+l.qty,0)-10);
});
test('Rejects invalid calendar date, future date, money and foreign account (a large buy is allowed: cash may go negative)',()=>{
 for(const f of [fields({date:'2026-02-30'}),fields({date:'2099-01-01'}),fields({qty:0}),fields({fee:-1}),fields({account:'foreign'})]){
  assert.throws(()=>buildOperation(fixture(),who,pid,{kind:'upsertTransaction',fields:f}));
 }
});
test('Protects referenced buys while permitting metadata edits',()=>{
 const raw=fixture(),old=raw.appTransactions.find(t=>t.id==='demo-buy-a');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'deleteTransaction',id:old.id}),/引用/);
 // Shrinking the buy below what the linked sell already used would leave that sell unmatched.
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',id:old.id,fields:fields({qty:99,price:old.price,fee:old.fee,date:old.tradeDate})}),/配不到/);
 const next=buildOperation(raw,who,pid,{kind:'upsertTransaction',id:old.id,fields:fields({qty:old.shares,price:old.price,fee:old.fee,date:old.tradeDate,note:'只改備註'})});
 assert.equal(next.appTransactions.find(t=>t.id===old.id).note,'只改備註');
});
test('Does not give member read-only access write rights',()=>{
 const raw=fixture();raw.portfolios[0].userId='other-owner';raw.portfolioMembers=[{userId:'review-user',portfolioId:pid,role:'VIEWER'}];
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields()}),/編輯權限/);
});
test('Delete newly unreferenced trade restores cash and inventory',()=>{
 const raw=fixture(),added=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields()}),id=added.appTransactions.at(-1).id;
 const removed=buildOperation(added,who,pid,{kind:'deleteTransaction',id});
 assert.deepEqual(removed.appTransactions,raw.appTransactions);
 assert.deepEqual(projectLedger(removed,who,pid).cash,projectLedger(raw,who,pid).cash);
});
test('Compression round-trip keeps full legacy state',async()=>assert.deepEqual(await decodeLedger(await compressLedger(fixture())),fixture()));
test('Cloud load has zero writes; inline legacy state upgrades atomically',async()=>{
 const raw=fixture(),docs=new Map([[head,{state:raw,ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old',customMetadata:42}]]),m=mockSdk(docs);
 const c=await createLedgerClient({}, {sdk:m.sdk});await c.reload();assert.equal(m.writes,0);
 await c.commit({kind:'upsertTransaction',fields:fields()},{wait:true});
 assert.equal(docs.get(head).customMetadata,42);assert.equal(docs.get(head).state,undefined);
 const saved=await decodeLedger(docs.get(head+'/chunks/chunk_0').data);assert.deepEqual(saved.extraUnknown,raw.extraUnknown);assert.equal(saved.appTransactions.at(-1).tradeTime,'10:30');
});
test('Cloud refuses stale main document without writing any chunks',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});await c.reload();
 docs.get(head).updatedAt='new-from-A';
 await assert.rejects(c.commit({kind:'upsertTransaction',fields:fields()},{wait:true}),{code:'stockbook/conflict'});
 assert.equal(m.writes,0);assert.equal(docs.size,1);
});
test('Cloud refuses changed chunks even when head metadata stayed identical',async()=>{
 const payload=await compressLedger(fixture()),docs=new Map([[head,{chunkCount:1,ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}],[head+'/chunks/chunk_0',{data:payload,index:0,ownerUid:who.uid}]]),m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});
 await c.reload();docs.get(head+'/chunks/chunk_0').data=payload+'changed';
 await assert.rejects(c.commit({kind:'upsertTransaction',fields:fields()},{wait:true}),{code:'stockbook/conflict'});assert.equal(m.writes,0);
});
test('Missing ledger, missing chunk and unverified identity never create documents',async()=>{
 for(const docs of [new Map(),new Map([[head,{chunkCount:1,updatedAt:'old'}]])]){
  const m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});await assert.rejects(c.reload());assert.equal(m.writes,0);
 }
 const m=mockSdk(new Map(),{...who,emailVerified:false}),c=await createLedgerClient({}, {sdk:m.sdk});await assert.rejects(c.reload(),/已驗證/);
});
test('Successive cloud writes use new baseline and preserve unrelated accounts',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});
 await c.reload();await c.commit({kind:'upsertTransaction',fields:fields()},{wait:true});await c.commit({kind:'upsertTransaction',fields:fields({time:'10:31'})},{wait:true});
 const saved=await decodeLedger(docs.get(head+'/chunks/chunk_0').data);assert.equal(saved.appTransactions.length,fixture().appTransactions.length+2);
 assert.deepEqual(saved.appTransactions.filter(t=>t.brokerAccountId==='review-b'),fixture().appTransactions.filter(t=>t.brokerAccountId==='review-b'));
});

test('Explicitly deselecting every sell lot cannot sell inventory silently',()=>{
 assert.throws(()=>buildOperation(fixture(),who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',sources:''})}),/可賣 0 股/);
});
test('Reconciliation acceptance uses legacy acceptance key and changes effective cash',()=>{
 const raw=fixture(),buy=raw.appTransactions.find(t=>t.id==='demo-buy-a');
 raw.brokerExecutions=[{...buy,id:'broker-filled-a',side:'BUY',fee:buy.fee-2,netAmount:buy.netAmount+2}];
 const before=projectLedger(raw,who,pid),link=before.reconciliation.find(l=>l.appTransactionId===buy.id);
 assert.equal(link.matchStatus,'FEE_TAX_DIFF');
 const saved=buildOperation(raw,who,pid,{kind:'acceptReconciliation',key:link.key}),after=projectLedger(saved,who,pid);
 assert.ok(saved.acceptedBrokerDiffs[link.key]);
 assert.equal(after.cash['review-a'],before.cash['review-a']+2);
 assert.equal(saved.appTransactions.find(t=>t.id===buy.id).fee,buy.fee,'Accepted broker amounts remain a separate legacy record');
});
test('Signout during compression cancels pending save before writing',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});
 await c.reload();
 const rejected=assert.rejects(c.commit({kind:'upsertTransaction',fields:fields()},{wait:true}),/登入狀態/);
 await c.signOut();await rejected;assert.equal(m.writes,0);assert.equal(c.view(),null);
});

test('Signout while transaction reads are pending cancels before any mutations',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),c=await createLedgerClient({}, {sdk:m.sdk});
 await c.reload();
 const run=m.sdk[2].runTransaction;let reached,release;
 const paused=new Promise(resolve=>{reached=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 m.sdk[2].runTransaction=async(db,fn)=>run(db,tx=>fn({...tx,get:async ref=>{const result=await tx.get(ref);if(ref===head){reached();await gate;}return result;}}));
 const rejected=assert.rejects(c.commit({kind:'upsertTransaction',fields:fields()},{wait:true}),/登入狀態/);
 await paused;await c.signOut();release();await rejected;assert.equal(m.writes,0);
});

test('Sell without chosen lots takes just enough lots, high price first',()=>{
 const raw=fixture(),options=sellOptions(raw,who,pid,fields({type:'sell'}));
 assert.ok(options.length>1,'fixture offers several lots');
 const saved=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',qty:10})});
 const sell=saved.appTransactions.at(-1);
 assert.equal(sell.linkedBuyTransactionId,options[0].value);
 assert.deepEqual(minimalLots(options,options[0].shares+1).map(o=>o.value),options.slice(0,2).map(o=>o.value));
});
test('Editing a trade saves the chosen category, including CORE',()=>{
 const raw=fixture(),old=projectLedger(raw,who,pid).trades.find(t=>t.id==='demo-buy-pm');
 const edit=category=>buildOperation(raw,who,pid,{kind:'upsertTransaction',id:old.id,fields:fields({type:'buy',account:old.account,code:old.code,date:old.date,time:old.time,qty:old.qty,price:old.price,fee:old.fee,tax:old.tax,note:old.note,category})}).appTransactions.find(t=>t.id===old.id).strategyCategory;
 assert.ok(CATEGORIES.includes('CORE'));
 assert.equal(edit('CORE'),'CORE');assert.equal(edit('TRADING'),'TRADING');
 assert.equal(edit('NOT_A_CATEGORY'),raw.appTransactions.find(t=>t.id===old.id).strategyCategory||'LONG_TERM');
});

// --- First-batch features: cash entries, quotes, editing matched trades, rebuy actions ---
function cash(overrides={}){return {cashType:'DEPOSIT',account:'review-a',date:taipeiToday(),amount:5000,note:'B 入金',...overrides};}
const cashOf=(raw,acc='review-a')=>projectLedger(raw,who,pid).cash[acc];
test('Deposit, dividend and withdrawal follow A cash rules and keep the benchmark price',()=>{
 const raw=fixture(),base=cashOf(raw);
 const bench={benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:101.234,benchmarkPriceSource:'YAHOO_FINANCE',benchmarkPriceDate:taipeiToday(),benchmarkPriceCapturedAt:new Date().toISOString()};
 let next=buildOperation(raw,who,pid,{kind:'upsertCash',fields:cash(),benchmark:bench});
 const dep=next.appTransactions.at(-1);
 assert.equal(dep.transactionType,'DEPOSIT');assert.equal(dep.price,5000);assert.equal(dep.shares,0);assert.equal(dep.netAmount,5000);assert.equal(dep.strategyCategory,'CORE');assert.equal(dep.securityId,'sec-0050');
 assert.equal(dep.benchmarkPrice,101.23);assert.equal(dep.benchmarkSymbol,'0050');
 assert.equal(cashOf(next),base+5000);
 next=buildOperation(next,who,pid,{kind:'upsertCash',fields:cash({cashType:'DIVIDEND',amount:321})});
 const div=next.appTransactions.at(-1);assert.equal(div.strategyCategory,'DIVIDEND');assert.equal(div.benchmarkPrice,undefined);
 assert.equal(cashOf(next),base+5321);
 next=buildOperation(next,who,pid,{kind:'upsertCash',fields:cash({cashType:'WITHDRAW',amount:1000})});
 assert.equal(next.appTransactions.at(-1).netAmount,-1000);assert.equal(cashOf(next),base+4321);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',fields:cash({cashType:'WITHDRAW',amount:base+10000})}),/現金不足/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',fields:cash({amount:0})}),/大於 0/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',fields:cash({cashType:'BUY'})}),/入金、出金/);
 const model=projectLedger(next,who,pid);
 assert.deepEqual(model.trades.filter(t=>t.cash).map(t=>t.type).sort(),['deposit','deposit','dividend','withdraw']);
});
test('Balance calibration records the gap as one marked deposit or withdrawal and can be deleted',()=>{
 const raw=fixture(),before=JSON.stringify(raw),cashA=d=>projectLedger(d,who,pid).cash['review-a'],base=cashA(raw);
 const bench={benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:100,benchmarkPriceSource:'X',benchmarkPriceDate:taipeiToday(),benchmarkPriceCapturedAt:'t'};
 let next=buildOperation(raw,who,pid,{kind:'calibrateCash',fields:{account:'review-a',actual:String(base-38)},benchmark:bench});
 assert.equal(JSON.stringify(raw),before,'raw ledger is not mutated');
 const w=next.appTransactions.at(-1);
 assert.equal(w.transactionType,'WITHDRAW');assert.equal(w.price,38);assert.equal(w.tradeDate,taipeiToday());assert.equal(w.benchmarkPrice,100);
 assert.deepEqual(w.cashCalibration,{actualBalance:base-38,ledgerBalance:base,difference:-38});assert.match(w.note,/餘額校準/);
 assert.equal(cashA(next),base-38);assert.equal(next.auditLogs.at(-1).action,'CALIBRATE_CASH');
 assert.equal(next.appTransactions.length,raw.appTransactions.length+1,'existing trades untouched');
 assert.equal(projectLedger(next,who,pid).trades.find(t=>t.id===w.id).calibration,true);
 next=buildOperation(next,who,pid,{kind:'calibrateCash',fields:{account:'review-a',actual:(base+12).toLocaleString('en-US')}});
 assert.equal(next.appTransactions.at(-1).transactionType,'DEPOSIT');assert.equal(next.appTransactions.at(-1).price,50);assert.equal(cashA(next),base+12);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'calibrateCash',fields:{account:'review-a',actual:String(base+12.4)}}),/一致/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'calibrateCash',fields:{account:'review-a',actual:''}}),/實際現金餘額/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'calibrateCash',fields:{account:'review-a',actual:'-5'}}),/實際現金餘額/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'calibrateCash',fields:{account:'nope',actual:'100'}}),/券商帳戶/);
 next=buildOperation(next,who,pid,{kind:'deleteTransaction',id:w.id});assert.equal(cashA(next),base+50);
});
test('Cash entries can be edited (same type) and deleted; benchmark is cleared when the date moves',()=>{
 const raw=fixture(),bench={benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:100,benchmarkPriceSource:'X',benchmarkPriceDate:taipeiToday(),benchmarkPriceCapturedAt:'t'};
 let next=buildOperation(raw,who,pid,{kind:'upsertCash',fields:cash(),benchmark:bench});const id=next.appTransactions.at(-1).id;
 next=buildOperation(next,who,pid,{kind:'upsertCash',id,fields:cash({amount:7000,note:'改金額'})});
 let tx=next.appTransactions.find(t=>t.id===id);assert.equal(tx.price,7000);assert.equal(tx.benchmarkPrice,100,'same date keeps benchmark');
 next=buildOperation(next,who,pid,{kind:'upsertCash',id,fields:cash({amount:7000,date:'2026-09-29'})});
 tx=next.appTransactions.find(t=>t.id===id);assert.equal(tx.benchmarkPrice,'','moved date drops stale benchmark so A can backfill');
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',id,fields:cash({cashType:'WITHDRAW'})}),/類型/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',id:'demo-buy-a',fields:cash()}),/不是現金/);
 const before=cashOf(next);next=buildOperation(next,who,pid,{kind:'deleteTransaction',id});
 assert.equal(cashOf(next),before-7000);assert.equal(next.appTransactions.some(t=>t.id===id),false);
});
test('Quotes are stored with the same id and fields as A and replace older quotes',()=>{
 const raw=fixture();raw.marketQuotes=[{id:'quote-review-p-sec-0050',portfolioId:pid,securityId:'sec-0050',price:110,quoteTime:'2026-10-01T02:00:00Z',createdAt:'c0'}];
 const next=buildOperation(raw,who,pid,{kind:'updateQuotes',quotes:[{securityId:'sec-0050',price:123.456,source:'YAHOO_FINANCE',sourceDate:'2026-10-06',quoteTime:'2026-10-06T05:00:00Z',yahooSymbol:'0050.TW'}]});
 assert.equal(next.marketQuotes.length,1);const q=next.marketQuotes[0];
 assert.equal(q.id,'quote-review-p-sec-0050');assert.equal(q.price,123.46);assert.equal(q.createdAt,'c0');assert.equal(q.finmindStockId,'0050');assert.equal(q.yahooSymbol,'0050.TW');
 assert.equal(projectLedger(next,who,pid).stocks['sec-0050'].price,123.46);
 assert.equal(next.auditLogs.at(-1).entityType,'market_quote');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateQuotes',quotes:[{securityId:'sec-0050',price:0}]}),/報價/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateQuotes',quotes:[{securityId:'nope',price:10}]}),/報價/);
});
test('Quote fetch falls back like A: Yahoo, then TWSE, then FinMind',async()=>{
 const stock={symbol:'0050',market:'TW'};assert.equal(yahooSymbolFor(stock),'0050.TW');assert.equal(yahooSymbolFor({symbol:'6488',market:'TWO'}),'6488.TWO');
 const seen=[];
 const fetcher=async url=>{seen.push(url);if(url.includes('yahoo'))return {ok:false,status:403,text:async()=>''};if(url.includes('twse'))return {ok:true,text:async()=>JSON.stringify({msgArray:[{z:'-',y:'191.5',d:'20261006'}]})};throw new Error('unexpected');};
 const q=await fetchQuote(stock,fetcher);
 assert.equal(q.price,191.5);assert.equal(q.source,'TWSE_SNAPSHOT');assert.equal(q.sourceDate,'2026-10-06');
 assert.ok(seen.some(u=>u.includes('r.jina.ai'))&&seen.some(u=>u.includes('allorigins')),'Yahoo proxies tried before TWSE');
 const none=await benchmarkFor(stock,'sec-0050',taipeiToday(),{fetcher:async()=>{throw new Error('offline');},timeoutMs:200});
 assert.equal(none,null,'benchmark is best effort');
});
test('Matched trades: amounts can change and matching is recomputed',()=>{
 const raw=fixture(),buy=raw.appTransactions.find(t=>t.id==='demo-buy-a');
 const sellPnl=d=>projectLedger(d,who,pid).raw.sellMatches.filter(m=>m.sellTransactionId==='demo-sell-am').reduce((s,m)=>s+Number(m.netProfit||0),0);
 const before=sellPnl(raw);
 const next=buildOperation(raw,who,pid,{kind:'upsertTransaction',id:buy.id,fields:fields({qty:buy.shares,price:90,fee:buy.fee,tax:buy.tax,date:buy.tradeDate,time:''})});
 assert.equal(next.appTransactions.find(t=>t.id===buy.id).price,90);
 assert.ok(sellPnl(next)>before,'cheaper buy raises the realized gain on the matched sell');
 // A linked sell can also change size; inventory for it is re-checked.
 const sell=raw.appTransactions.find(t=>t.id==='demo-sell-am');
 const bigger=buildOperation(raw,who,pid,{kind:'upsertTransaction',id:sell.id,fields:fields({type:'sell',qty:150,price:sell.price,fee:sell.fee,tax:sell.tax,date:sell.tradeDate,time:'',sources:sell.linkedBuyTransactionId})});
 assert.equal(bigger.appTransactions.find(t=>t.id===sell.id).shares,150);
});
test('Borrow sell from several lots, buy-back cycle, and their limits (A rules)',()=>{
 const raw=fixture(),before=projectLedger(raw,who,pid),total=m=>m.lots.reduce((s,l)=>s+l.qty,0);
 const options=borrowOptions(raw,who,pid,fields({type:'sell'}));
 assert.ok(options.some(o=>o.value==='demo-buy-pm')&&options.some(o=>o.value==='demo-buy-a'));
 const borrowSell=o=>fields({type:'sell',borrow:'sell',qty:150,price:112,fee:0,tax:0,sources:'demo-buy-pm,demo-buy-a',...o});
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:borrowSell({qty:400})}),/借出股數/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:borrowSell({sources:''})}),/借券來源/);
 const lent=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:borrowSell()}),sell=lent.appTransactions.at(-1);
 assert.equal(sell.borrowRebuyType,'BORROW_SELL');assert.equal(sell.sourceInventoryLotId,'demo-buy-pm,demo-buy-a');assert.equal(sell.linkedBuyTransactionId,'');
 let m=projectLedger(lent,who,pid);
 assert.equal(total(m),total(before)-150,'lent shares leave the sellable inventory');
 assert.deepEqual(m.cycles.map(c=>[c.id,c.remaining,c.status]),[[sell.id,150,'open']]);
 assert.equal(borrowOptions(lent,who,pid,fields({type:'sell'})).reduce((s,o)=>s+o.shares,0),total(before)-150-100,'other account not offered; reserved shares not lendable twice');
 // Buy-back fills the cycle.
 // Buying more than the borrow owes: the extra becomes a normal buy instead of an error.
 const over=buildOperation(lent,who,pid,{kind:'upsertTransaction',fields:fields({cycle:sell.id,qty:200,price:108,fee:0})});
 assert.deepEqual(over.appTransactions.slice(-2).map(t=>[t.borrowRebuyType,t.rebuyCycleId,t.shares]),[['REBUY_FILL',sell.id,150],['','',50]]);
 assert.equal(projectLedger(over,who,pid).cycles[0].status,'closed');assert.equal(total(projectLedger(over,who,pid)),total(before)+50);
 assert.throws(()=>buildOperation(lent,who,pid,{kind:'upsertTransaction',fields:fields({cycle:sell.id,account:'review-b'})}),/相同/);
 assert.throws(()=>buildOperation(lent,who,pid,{kind:'upsertTransaction',fields:fields({cycle:'nope'})}),/借券任務/);
 const filled=buildOperation(lent,who,pid,{kind:'upsertTransaction',fields:fields({cycle:sell.id,qty:100,price:108,fee:0})}),fill=filled.appTransactions.at(-1);
 assert.equal(fill.borrowRebuyType,'REBUY_FILL');assert.equal(fill.rebuyCycleId,sell.id);
 m=projectLedger(filled,who,pid);
 assert.deepEqual(m.cycles.map(c=>[c.remaining,c.filled,c.status]),[[50,100,'partial']]);
 assert.equal(total(m),total(before)-50,'returned shares are sellable again');
 // Edits follow the same checks; the fill keeps its cycle.
 const repriced=buildOperation(filled,who,pid,{kind:'upsertTransaction',id:fill.id,fields:fields({qty:100,price:104,fee:0})});
 assert.equal(repriced.appTransactions.find(t=>t.id===fill.id).rebuyCycleId,sell.id);
 assert.throws(()=>buildOperation(filled,who,pid,{kind:'upsertTransaction',id:fill.id,fields:fields({qty:151,price:104,fee:0})}),/待回補/);
 assert.throws(()=>buildOperation(filled,who,pid,{kind:'upsertTransaction',id:sell.id,fields:borrowSell({qty:90})}),/已回補/);
 const bigger=buildOperation(filled,who,pid,{kind:'upsertTransaction',id:sell.id,fields:borrowSell({qty:120,sources:'demo-buy-pm,demo-buy-a'})});
 assert.equal(projectLedger(bigger,who,pid).cycles[0].remaining,20);
 assert.throws(()=>buildOperation(filled,who,pid,{kind:'deleteTransaction',id:sell.id}),/回補/);
 const unfilled=buildOperation(filled,who,pid,{kind:'deleteTransaction',id:fill.id});
 assert.equal(projectLedger(unfilled,who,pid).cycles[0].remaining,150);
 assert.equal(total(projectLedger(buildOperation(unfilled,who,pid,{kind:'deleteTransaction',id:sell.id}),who,pid)),total(before));
});
test('借券回補 covers several borrows in tick order; less leaves the rest owed, more becomes inventory',()=>{
 const raw=fixture(),before=projectLedger(raw,who,pid),total=m=>m.lots.reduce((s,l)=>s+l.qty,0);
 const lend=(r,o)=>{const n=buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',borrow:'sell',qty:50,fee:0,tax:0,...o})});return [n,n.appTransactions.at(-1)];};
 const [one,first]=lend(raw,{price:112,sources:'demo-buy-pm'}),[two,second]=lend(one,{price:115,sources:'demo-buy-a'});
 const cover=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({price:108,...o})});
 const left=m=>Object.fromEntries(m.cycles.map(c=>[c.id,c.remaining]));
 // Tick order second → first, 30 shares: all from the second, the first untouched.
 let next=cover(two,{cycle:second.id+','+first.id,qty:30,fee:5});
 assert.deepEqual(left(projectLedger(next,who,pid)),{[first.id]:50,[second.id]:20});
 assert.equal(next.appTransactions.length,two.appTransactions.length+1,'a borrow that takes nothing gets no record');
 // 120 shares: 50 to the second, 50 to the first, 20 left over as a normal buy; fee and tax add up to the trade.
 next=cover(two,{cycle:second.id+','+first.id,qty:120,fee:20,tax:7,category:'TRADING'});
 const parts=next.appTransactions.slice(-3);
 assert.deepEqual(parts.map(t=>[t.borrowRebuyType,t.rebuyCycleId,t.shares]),[['REBUY_FILL',second.id,50],['REBUY_FILL',first.id,50],['','',20]]);
 assert.equal(parts.reduce((s,t)=>s+t.fee,0),20);assert.equal(parts.reduce((s,t)=>s+t.tax,0),7);
 assert.equal(parts[2].strategyCategory,'TRADING');assert.equal(parts[2].buyIntent,'NEW');
 const m=projectLedger(next,who,pid);
 assert.deepEqual(left(m),{[first.id]:0,[second.id]:0});
 assert.equal(total(m),total(before)+20,'returned shares are back and the extra 20 is new inventory');
 const cash=r=>projectLedger(r,who,pid).cash['review-a'];
 assert.equal(Math.round((cash(two)-cash(next))*100)/100,120*108+27,'cash drops by the whole trade once');
 // Exactly what is owed: no extra buy.
 assert.equal(cover(two,{cycle:first.id+','+second.id,qty:100,fee:0}).appTransactions.length,two.appTransactions.length+2);
 // Bad picks.
 assert.throws(()=>cover(two,{cycle:first.id+','+first.id,qty:10}),/重複/);
 assert.throws(()=>cover(two,{cycle:first.id+',nope',qty:10}),/借券任務/);
 const done=cover(two,{cycle:first.id,qty:50,fee:0});
 assert.throws(()=>cover(done,{cycle:first.id,qty:10}),/已全部回補/);
 assert.throws(()=>cover(two,{cycle:first.id,qty:10,date:'2000-01-02'}),/早於/);
});
test('Adds a security like A and rejects duplicates',()=>{
 const raw=fixture();
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createSecurity',fields:{symbol:'0050'}}),/已存在/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createSecurity',fields:{symbol:'台積'}}),/代號/);
 const next=buildOperation(raw,who,pid,{kind:'createSecurity',fields:{symbol:' 2330 ',name:'台積電'}}),sec=next.securities.at(-1);
 assert.deepEqual([sec.symbol,sec.name,sec.market,sec.currency,sec.assetType],['2330','台積電','TW','TWD','STOCK']);
 assert.equal(buildOperation(raw,who,pid,{kind:'createSecurity',fields:{symbol:'00919'}}).securities.at(-1).assetType,'ETF');
 assert.equal(projectLedger(next,who,pid).stocks[sec.id].symbol,'2330');
 assert.equal(next.auditLogs.at(-1).entityType,'security');
 const bought=buildOperation(next,who,pid,{kind:'upsertTransaction',fields:fields({code:sec.id,qty:10,price:900})});
 assert.ok(projectLedger(bought,who,pid).lots.some(l=>l.code===sec.id));
});
test('Sell matching can be viewed and changed (A save-match)',()=>{
 const raw=fixture(),m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches['demo-sell-am'].map(x=>[x.buy,x.qty]),[['demo-buy-a',100]]);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateMatch',id:'demo-sell-am',sources:'demo-buy-b'}),/無效/,'other account');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateMatch',id:'demo-sell-am',sources:'demo-buy-pm',shares:0}),/配對股數/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateMatch',id:'demo-buy-a',sources:'demo-buy-pm'}),/一般賣出/);
 const moved=buildOperation(raw,who,pid,{kind:'updateMatch',id:'demo-sell-am',sources:'demo-buy-pm',shares:100});
 assert.deepEqual(projectLedger(moved,who,pid).matches['demo-sell-am'].map(x=>[x.buy,x.qty,x.price]),[['demo-buy-pm',100,105]]);
 assert.equal(moved.auditLogs.at(-1).action,'UPDATE_MATCH');
 const partial=buildOperation(raw,who,pid,{kind:'updateMatch',id:'demo-sell-am',sources:'demo-buy-a',shares:60});
 assert.equal(projectLedger(partial,who,pid).matches['demo-sell-am'][0].qty,60);
 assert.equal(projectLedger(partial,who,pid).trades.find(t=>t.id==='demo-sell-am').manual,60);
});
test('Inventory cost exchange: create, preview, delete, and protection after selling',()=>{
 const raw=buildOperation(fixture(),who,pid,{kind:'upsertTransaction',fields:fields({date:'2026-10-01',qty:100,price:120,fee:0})}),extra=raw.appTransactions.at(-1);
 const ex=o=>({source:'demo-buy-pm',externalPrice:95,date:'2026-10-02',label:'外部帳戶',targets:[{id:extra.id,reduction:5}],...o});
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createCostExchange',fields:ex({source:'demo-buy-a'})}),/完整未售出/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createCostExchange',fields:ex({date:'2026-09-30'})}),/買進日期/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createCostExchange',fields:ex({targets:[{id:'demo-buy-b',reduction:1}]})}),/資格/,'other account');
 assert.equal(exchangePreview(raw,who,pid,ex()).sourceFinalPrice,100);
 const next=buildOperation(raw,who,pid,{kind:'createCostExchange',fields:ex()}),m=projectLedger(next,who,pid);
 assert.equal(m.lots.find(l=>l.buyTx==='demo-buy-pm').cost,100);assert.equal(m.lots.find(l=>l.buyTx===extra.id).cost,115);
 assert.equal(m.exchanges.length,1);assert.equal(m.exchanges[0].redistributed,500);assert.equal(m.exchanges[0].deletable,true);
 assert.equal(next.inventoryCostExchanges[0].externalAccountLabel,'外部帳戶');
 assert.equal(buildOperation(next,who,pid,{kind:'deleteCostExchange',id:next.inventoryCostExchanges[0].id}).inventoryCostExchanges.length,0);
 const sold=buildOperation(next,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',qty:10,price:130,sources:'demo-buy-pm'})});
 assert.equal(projectLedger(sold,who,pid).exchanges[0].deletable,false);
 assert.throws(()=>buildOperation(sold,who,pid,{kind:'deleteCostExchange',id:next.inventoryCostExchanges[0].id}),/不能撤銷/);
 assert.equal(buildOperation(next,who,pid,{kind:'deleteTransaction',id:extra.id}).inventoryCostExchanges.length,0,'deleting a buy removes its exchanges, as in A');
});
test('Rebuy: a B buy fills the plan like A, and plans can be closed manually',()=>{
 const raw=fixture(),task=projectLedger(raw,who,pid).rebuy.find(r=>r.id==='demo-sell-am');
 assert.ok(task,'fixture has an open rebuy plan');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({rebuyIds:task.id,date:'2026-09-29'})}),/早於/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({rebuyIds:task.id,account:'review-b'})}),/相同/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({rebuyIds:'nope'})}),/不存在/);
 const next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({rebuyIds:task.id,qty:task.qty,price:task.target})});
 const tx=next.appTransactions.at(-1);
 assert.equal(tx.buyIntent,'REBUY');assert.equal(tx.rebuySellTransactionIds,task.id);assert.equal(tx.strategyCategory,'REBUY');
 assert.equal(projectLedger(next,who,pid).rebuy.some(r=>r.id===task.id),false,'filled plan leaves the open list');
 const t=projectLedger(next,who,pid).trades.find(x=>x.id===tx.id);assert.equal(t.linked,true);assert.equal(t.refd,false);
 const removed=buildOperation(next,who,pid,{kind:'deleteTransaction',id:tx.id});
 assert.ok(projectLedger(removed,who,pid).rebuy.some(r=>r.id===task.id),'deleting the rebuy buy reopens the plan');
 assert.throws(()=>buildOperation(next,who,pid,{kind:'deleteTransaction',id:task.id}),/引用/,'sell with a rebuy cannot be deleted');
 const closed=buildOperation(raw,who,pid,{kind:'closeRebuy',sellIds:[task.id]});
 assert.deepEqual(closed.manualClosedRebuySellIds,[task.id]);assert.equal(projectLedger(closed,who,pid).rebuy.length,0);
 assert.equal(closed.auditLogs.at(-1).action,'MANUAL_CLOSE');
 assert.throws(()=>buildOperation(closed,who,pid,{kind:'closeRebuy',sellIds:[task.id]}),/已改變/);
});
test('Rebuy: picks are deducted in the order chosen, and the shares need not match (A 依順位扣除)',()=>{
 const base=fixture(),first=projectLedger(base,who,pid).rebuy.find(r=>r.id==='demo-sell-am');
 const raw=buildOperation(base,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',code:first.code,qty:10,price:130})}),second=projectLedger(raw,who,pid).rebuy.find(r=>r.id===raw.appTransactions.at(-1).id);
 assert.ok(second,'second plan is open');
 const left=d=>Object.fromEntries(projectLedger(d,who,pid).rebuy.map(r=>[r.id,r.qty]));
 const part=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({code:first.code,rebuyIds:second.id+','+first.id,qty:second.qty+1,price:100})});
 assert.equal(part.appTransactions.at(-1).rebuySellTransactionIds,second.id+','+first.id,'pick order is kept');
 assert.equal(left(part)[second.id],undefined,'first pick is filled first');assert.equal(left(part)[first.id],first.qty-1,'the rest goes to the next pick');
 const over=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({code:first.code,rebuyIds:first.id,qty:first.qty+50,price:100})});
 assert.equal(left(over)[first.id],undefined,'extra shares beyond the plan are allowed');assert.equal(over.appTransactions.at(-1).shares,first.qty+50);
});
test('Cash transfers move cash between accounts without counting as deposits (A 現金轉帳)',()=>{
 const raw=fixture(),cash=d=>projectLedger(d,who,pid).cash,before=cash(raw),f=o=>({from:'review-a',to:'review-b',date:taipeiToday(),amount:1000,fee:10,note:'轉帳',...o});
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertCashTransfer',fields:f({to:'review-a'})}),/不可相同/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertCashTransfer',fields:f({amount:99999999})}),/不足/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertCashTransfer',fields:f({amount:0})}),/大於 0/);
 const next=buildOperation(raw,who,pid,{kind:'upsertCashTransfer',fields:f()}),id=next.accountTransfers.at(-1).id;
 assert.equal(cash(next)['review-a'],before['review-a']-1010);assert.equal(cash(next)['review-b'],before['review-b']+1000);
 assert.equal(projectLedger(next,who,pid).transfers[0].amount,1000);assert.equal(next.auditLogs.at(-1).entityType,'account_transfer');
 const edited=buildOperation(next,who,pid,{kind:'upsertCashTransfer',id,fields:f({amount:1500,fee:0})});
 assert.equal(cash(edited)['review-a'],before['review-a']-1500);assert.equal(edited.accountTransfers.length,1);
 // review-b starts below zero in the fixture: an edit may not push it further down.
 assert.ok(before['review-b']<0);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCashTransfer',id,fields:f({amount:500,fee:0})}),/現金會變成/);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'deleteCashTransfer',id}),/現金會變成/);
});
test('Position transfers are recorded like A and do not move inventory',()=>{
 const raw=fixture(),lots=d=>JSON.stringify(projectLedger(d,who,pid).lots.map(l=>[l.source,l.account,l.qty]));
 const f={code:'sec-0050',from:'review-a',to:'review-b',date:taipeiToday(),shares:100,basis:10000,note:''};
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'upsertPositionTransfer',fields:{...f,shares:1.5}}),/正整數/);
 const next=buildOperation(raw,who,pid,{kind:'upsertPositionTransfer',fields:f}),id=next.positionTransfers[0].id;
 assert.equal(lots(next),lots(raw));assert.equal(projectLedger(next,who,pid).positions[0].basis,10000);
 assert.equal(buildOperation(next,who,pid,{kind:'upsertPositionTransfer',id,fields:{...f,shares:50}}).positionTransfers[0].shares,50);
 assert.equal(buildOperation(next,who,pid,{kind:'deletePositionTransfer',id}).positionTransfers.length,0);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'deleteSecurity',id:'sec-0050'}),/不能刪除/);
});
test('Ledger structure: portfolios, broker accounts, fees and settings',()=>{
 const raw=fixture();
 const p=buildOperation(raw,who,pid,{kind:'upsertPortfolio',fields:{name:'第二本帳'}}),newPid=p.portfolios.at(-1).id;
 assert.ok(projectLedger(p,who,pid).portfolios.some(x=>x.name==='第二本帳'));
 assert.equal(projectLedger(p,who,newPid).portfolioId,newPid,'new portfolio can be opened');
 assert.equal(buildOperation(p,who,pid,{kind:'upsertPortfolio',id:pid,fields:{name:'改名'}}).portfolios.find(x=>x.id===pid).name,'改名');
 const a=buildOperation(raw,who,pid,{kind:'upsertBrokerAccount',fields:{brokerId:'broker-fubon',name:'富邦',isDefault:true}}),acc=a.brokerAccounts.at(-1);
 assert.equal(acc.brokerId,'broker-fubon');assert.equal(a.brokerAccounts.filter(x=>x.portfolioId===pid&&x.isDefault).length,1);
 assert.ok(projectLedger(a,who,pid).accounts.some(x=>x.id===acc.id));
 const off=buildOperation(a,who,pid,{kind:'upsertBrokerAccount',id:acc.id,fields:{name:'富邦',active:false}});
 assert.equal(projectLedger(off,who,pid).accounts.some(x=>x.id===acc.id),false,'inactive accounts leave the pickers');
 assert.equal(buildOperation(a,who,pid,{kind:'deleteBrokerAccount',id:acc.id}).brokerAccounts.some(x=>x.id===acc.id),false);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'deleteBrokerAccount',id:'review-a'}),/停用/);
 const broker=raw.brokerAccounts.find(x=>x.id==='review-a').brokerId,cost=d=>estimateCosts(d,who,pid,{type:'buy',account:'review-a',code:'sec-0050',price:100,qty:1000});
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'saveBrokerFees',fields:{brokerId:broker,feeRate:1.425,discountRate:0.28,minFee:1,stockSellTaxRate:0.003,etfSellTaxRate:0.001}}),/小數/);
 const fees=buildOperation(raw,who,pid,{kind:'saveBrokerFees',fields:{brokerId:broker,feeRate:0.001425,discountRate:0.6,minFee:20,stockSellTaxRate:0.003,etfSellTaxRate:0.001}});
 assert.equal(cost(fees).fee,Math.max(20,Math.floor(100000*0.001425*0.6)));assert.notEqual(cost(fees).fee,cost(raw).fee);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'saveSettings',fields:{defaultSecurity:'9999',defaultRebuyOffset:0.5,coreHoldingShares:0,priceTolerance:0,amountTolerance:5,feeAllocationMethod:'BY_SHARES'}}),/清單/);
 const set=buildOperation(raw,who,pid,{kind:'saveSettings',fields:{defaultSecurity:'0050',defaultRebuyOffset:1,coreHoldingShares:2000,priceTolerance:0.05,amountTolerance:5,feeAllocationMethod:'BY_SHARES'}});
 assert.equal(projectLedger(set,who,pid).settings.defaultRebuyOffset,1);assert.equal(set.auditLogs.at(-1).entityType,'portfolio_settings');
});
test('Securities can be edited, and deleted only when unused',()=>{
 const raw=buildOperation(fixture(),who,pid,{kind:'createSecurity',fields:{symbol:'2317',name:'鴻海'}}),sec=raw.securities.at(-1);
 const ed=buildOperation(raw,who,pid,{kind:'updateSecurity',id:sec.id,fields:{symbol:'2317',name:'鴻海精密',market:'TW',yahooSymbol:'2317.TW',assetType:'STOCK'}});
 assert.equal(ed.securities.at(-1).name,'鴻海精密');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateSecurity',id:sec.id,fields:{symbol:'0050'}}),/已存在/);
 assert.equal(buildOperation(raw,who,pid,{kind:'deleteSecurity',id:sec.id}).securities.some(x=>x.id===sec.id),false);
 assert.equal(projectLedger(raw,who,pid).stocks[sec.id].used,false);assert.equal(projectLedger(raw,who,pid).stocks['sec-0050'].used,true);
});
test('First use: B creates a new ledger only where none exists',async()=>{
 const raw=starterLedger(who,{portfolioName:'我的帳本',brokerId:'broker-fubon',accountName:'富邦主帳戶'}),m=projectLedger(raw,who,'');
 assert.equal(m.portfolios[0].name,'我的帳本');assert.equal(m.accounts.length,2);assert.equal(m.trades.length,0);assert.ok(m.defaultCode);
 // A REST commit with exists:false preconditions: it creates both documents or neither, and never overwrites.
 const docs=new Map(),user={...who,getIdToken:async()=>'id-token'},sdkA=mockSdk(docs,user),calls=[];
 const fetcher=async(url,init)=>{const body=JSON.parse(init.body);calls.push({url,auth:init.headers.Authorization,body});
  if(body.writes.some(w=>w.currentDocument?.exists!==false))return {ok:false,status:400,json:async()=>({})};
  const paths=body.writes.map(w=>w.update.name.split('/documents/')[1]);
  if(paths.some(p=>docs.has(p)))return {ok:false,status:409,json:async()=>({error:{status:'ALREADY_EXISTS'}})};
  body.writes.forEach((w,i)=>docs.set(paths[i],Object.fromEntries(Object.entries(w.update.fields).map(([k,v])=>[k,v.integerValue!==undefined?Number(v.integerValue):v.booleanValue??v.stringValue]))));
  return {ok:true,status:200,json:async()=>({})};};
 const c=await createLedgerClient({projectId:'demo-p'}, {sdk:sdkA.sdk,fetcher});
 await assert.rejects(c.reload(),{code:'stockbook/no-ledger'});
 const model=await c.createLedger({portfolioName:'我的帳本',brokerId:'broker-cathay',accountName:'主帳戶'});
 assert.equal(calls[0].url,'https://firestore.googleapis.com/v1/projects/demo-p/databases/(default)/documents:commit');assert.equal(calls[0].auth,'Bearer id-token');
 assert.equal(model.portfolios[0].name,'我的帳本');assert.equal(docs.get(head).ownerUid,who.uid);assert.equal(docs.get(head).ownerEmail,who.email);assert.equal(docs.get(head).chunkCount,1);
 const acct=model.accounts.find(a=>a.id!=='all').id,after=await c.commit({kind:'upsertCash',fields:{cashType:'DEPOSIT',account:acct,date:taipeiToday(),amount:5000}},{wait:true});
 assert.equal(after.cash[acct],5000);
 const saved=JSON.stringify(docs.get(head));
 await assert.rejects(c.createLedger({}),{code:'stockbook/exists'});assert.equal(JSON.stringify(docs.get(head)),saved,'a second create never overwrites');
 const denied=await createLedgerClient({projectId:'demo-p'}, {sdk:mockSdk(new Map(),user).sdk,fetcher:async()=>({ok:false,status:403,json:async()=>({error:{status:'PERMISSION_DENIED'}})})});
 await assert.rejects(denied.createLedger({}),{code:'stockbook/create-denied'});
 const offline=await createLedgerClient({projectId:'demo-p'}, {sdk:mockSdk(new Map(),user).sdk,fetcher:async()=>{throw new TypeError('Failed to fetch');}});
 await assert.rejects(offline.createLedger({}),{code:'unavailable',message:/連線失敗/});
});
const CSV='﻿證券對帳單\n股名,日期,成交股數,淨收付金額,買賣別,成交價,成本,手續費,交易稅,委託書號\n元大台灣50,2026/09/29,"300","-30,012",現買,"100","30,000","12","0",A1\n元大台灣50,2026/09/30,"100","-10,509",現買,"105","10,500","9","0",A2\n元大台灣50,2026/09/25,"50","-5,002",現買,"100","5,000","2","0",A3\n';
test('CSV import like A: records broker rows, skips duplicates, feeds reconciliation, and batches can be deleted',()=>{
 const raw=fixture();
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'importFile',account:'review-a',text:'a,b\n1,2',filename:'x.csv'}),/header/);
 const next=buildOperation(raw,who,pid,{kind:'importFile',account:'review-a',text:CSV,filename:'對帳單.csv'}),m=projectLedger(next,who,pid);
 assert.equal(next.brokerExecutions.length,3);assert.equal(m.batches[0].created,3);assert.equal(m.batches[0].filename,'對帳單.csv');
 assert.equal(next.auditLogs.at(-1).action,'IMPORT');assert.equal(next.appTransactions.length,raw.appTransactions.length,'CSV never creates trades');
 const status=d=>Object.fromEntries(projectLedger(d,who,pid).reconciliation.map(l=>[l.tradeDate+'/'+l.matchStatus,1]));
 assert.ok(status(next)['2026-09-25/MISSING_IN_APP']);assert.ok(status(next)['2026-09-30/FEE_TAX_DIFF']);
 const again=buildOperation(next,who,pid,{kind:'importFile',account:'review-a',text:CSV,filename:'again.csv'});
 assert.equal(again.brokerExecutions.length,3);assert.equal(projectLedger(again,who,pid).batches[0].duplicate,3);
 // Bulk accept, then deleting the batch also clears those acceptances (A clearAcceptedBrokerDiffsForDeletedData).
 const keys=projectLedger(next,who,pid).reconciliation.filter(l=>['FEE_TAX_DIFF','AMOUNT_DIFF'].includes(l.matchStatus)&&!l.settled).map(l=>l.key);
 assert.ok(keys.length);const accepted=buildOperation(next,who,pid,{kind:'acceptReconciliation',keys});
 assert.equal(Object.keys(accepted.acceptedBrokerDiffs).length,keys.length);
 const removed=buildOperation(accepted,who,pid,{kind:'deleteImportBatch',id:next.importBatches.at(-1).id});
 assert.equal(removed.brokerExecutions.length,0);assert.equal(removed.rawImportRows.length,0);assert.deepEqual(removed.acceptedBrokerDiffs,{});
 assert.equal(removed.appTransactions.length,raw.appTransactions.length);
});
test('JSON ledger import creates trades; deleting the batch removes them',()=>{
 const raw=fixture(),json=JSON.stringify([{id:'j-1',date:'2026-09-20',type:'BUY',symbol:'0050',price:90,shares:10,fee:1,tax:0}]);
 const next=buildOperation(raw,who,pid,{kind:'importFile',account:'review-a',sourceType:'JSON_LEDGER',text:json,filename:'ledger.json'});
 const tx=next.appTransactions.at(-1);assert.equal(tx.sourceType,'JSON_IMPORT');assert.equal(tx.sourceTransactionId,'j-1');
 assert.equal(projectLedger(buildOperation(next,who,pid,{kind:'importFile',account:'review-a',sourceType:'JSON_LEDGER',text:json,filename:'ledger.json'}),who,pid).batches[0].duplicate,1);
 const removed=buildOperation(next,who,pid,{kind:'deleteImportBatch',id:next.importBatches.at(-1).id});
 assert.equal(removed.appTransactions.some(t=>t.id===tx.id),false);
 // A batch whose deposit has already been spent can't be deleted, and the message says why.
 const dep=buildOperation(raw,who,pid,{kind:'importFile',account:'review-a',sourceType:'JSON_LEDGER',text:JSON.stringify([{id:'j-dep',date:'2026-09-20',type:'DEPOSIT',price:500000,shares:0,fee:0,tax:0}]),filename:'cash.json'});
 const spent=buildOperation(dep,who,pid,{kind:'upsertTransaction',fields:fields({qty:3000,price:100,fee:0})});
 assert.throws(()=>buildOperation(spent,who,pid,{kind:'deleteImportBatch',id:dep.importBatches.at(-1).id}),/這批匯入的入出金已被之後的交易使用/);
});
test('Import templates can be added and removed; the default stays',()=>{
 const raw=fixture();
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'createTemplate',fields:{name:'自訂',brokerId:'broker-fubon',mapping:'{bad'}}),/JSON/);
 const next=buildOperation(raw,who,pid,{kind:'createTemplate',fields:{name:'富邦 CSV',brokerId:'broker-fubon',mapping:'{"tradeDate":"成交日"}'}});
 const t=projectLedger(next,who,pid).templates.find(x=>x.name==='富邦 CSV');assert.equal(t.mapping.tradeDate,'成交日');
 assert.throws(()=>buildOperation(next,who,pid,{kind:'deleteTemplate',id:'tpl-cathay-default'}),/不能刪除/);
 assert.equal(projectLedger(buildOperation(next,who,pid,{kind:'deleteTemplate',id:t.id}),who,pid).templates.some(x=>x.id===t.id),false);
});
test('Reports use A\'s report model: 0050 benchmark, P&L, PDF and Excel documents',()=>{
 const raw=fixture(),before=JSON.stringify(raw),r=reportView(raw,who,pid);
 assert.ok(!r.empty,r.empty);assert.ok(r.model.reportDate);assert.ok(r.model.benchmark);assert.ok(Array.isArray(r.insights)&&r.insights.length);
 assert.equal(typeof r.quality.winRate,'number');assert.equal(typeof r.cashflow.totalAssets,'number');
 const pdf=reportPdf(raw,who,pid);assert.match(pdf.html,/<html/i);assert.ok(pdf.html.includes(pdf.model.reportDate));
 assert.match(reportXls(raw,who,pid),/0050 操作績效追蹤/);
 const one=reportView(raw,who,pid,'review-a');assert.ok(one.empty||one.model.transactions.every(t=>t.brokerAccountId==='review-a'));
 assert.equal(JSON.stringify(raw),before,'Reports must not mutate the ledger');
 assert.ok(reportView(starterLedger(who),who,'').empty,'An empty ledger reports that there is no data');
});
test('Backfills missing 0050 benchmark prices on deposits and withdrawals only',()=>{
 const raw=fixture();raw.appTransactions.filter(t=>['DEPOSIT','WITHDRAW'].includes(t.transactionType)).forEach(t=>{delete t.benchmarkPrice;});
 const missing=missingBenchmarks(raw,who,pid);assert.ok(missing.length>0);
 const b={benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:101.234,benchmarkPriceSource:'TEST',benchmarkPriceDate:'2026-01-02',benchmarkPriceCapturedAt:'2026-01-02T00:00:00Z'};
 const next=buildOperation(raw,who,pid,{kind:'backfillBenchmarks',rows:missing.map(m=>({id:m.id,fields:b}))});
 assert.equal(missingBenchmarks(next,who,pid).length,0);assert.equal(next.appTransactions.find(t=>t.id===missing[0].id).benchmarkPrice,101.23);
 assert.throws(()=>buildOperation(next,who,pid,{kind:'backfillBenchmarks',rows:missing.map(m=>({id:m.id,fields:b}))}),/已改變/);
 const buy=raw.appTransactions.find(t=>t.transactionType==='BUY');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'backfillBenchmarks',rows:[{id:buy.id,fields:b}]}),/已改變/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'backfillBenchmarks',rows:[{id:missing[0].id,fields:{}}]}),/查不到/);
});
test('JSON backup uses A\'s stockbook-backup-v2 format; restore replaces the ledger and rejects a damaged file',async()=>{
 const raw=fixture(),env=await mobileBackupEnvelope(raw,who,pid);
 assert.equal(env.format,'stockbook-backup-v2');assert.equal(env.schemaVersion,2);assert.equal(env.checksum.algorithm,'SHA-256');assert.match(env.checksum.value,/^[0-9a-f]{64}$/);
 const state=await mobileParseBackup(JSON.parse(JSON.stringify(env)));assert.equal(state.appTransactions.length,raw.appTransactions.length);
 const tampered=JSON.parse(JSON.stringify(env));tampered.state.appTransactions[0].price=999;
 await assert.rejects(mobileParseBackup(tampered),/驗證失敗/);
 // Change the ledger, then restore the earlier backup: the new trade disappears, and the restore is audited.
 const changed=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields()});
 assert.equal(contentCount(changed),contentCount(raw)+1);
 const restored=buildOperation(changed,who,pid,{kind:'restoreBackup',state,createdAt:env.createdAt,source:env.source});
 assert.equal(restored.appTransactions.length,raw.appTransactions.length);
 assert.equal(restored.auditLogs.at(-1).action,'RESTORE_BACKUP');assert.deepEqual(restored.extraUnknown,raw.extraUnknown);
 assert.deepEqual(projectLedger(restored,who,pid).cash,projectLedger(raw,who,pid).cash);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'restoreBackup',state:{}}),/不正確/);
});
test('Review fixes: lent buys, cost-exchanged buys, negative cash and ledger permissions',()=>{
 const raw=fixture();
 // 1. Shrinking a buy that a borrow sell lends from is rejected once the source lots can no longer cover the lent shares.
 const lent=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',borrow:'sell',qty:250,price:112,fee:0,tax:0,sources:'demo-buy-pm,demo-buy-a'})});
 const t=lent.appTransactions.find(x=>x.id==='demo-buy-pm'),edit=o=>({kind:'upsertTransaction',id:'demo-buy-pm',fields:fields({date:t.tradeDate,account:t.brokerAccountId,qty:t.shares,price:t.price,fee:t.fee,tax:t.tax,...o})});
 assert.throws(()=>buildOperation(lent,who,pid,edit({qty:1})),/借不到足夠庫存/);
 assert.ok(buildOperation(lent,who,pid,edit({qty:60})),'200 + 60 still covers 250');
 assert.ok(buildOperation(lent,who,pid,edit({note:'只改備註'})));
 // 2. A buy touched by a cost exchange can't change size or price until the exchange is undone.
 const base=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({date:'2026-10-01',qty:100,price:120,fee:0})}),extra=base.appTransactions.at(-1);
 const ex=buildOperation(base,who,pid,{kind:'createCostExchange',fields:{source:'demo-buy-pm',externalPrice:95,date:'2026-10-02',label:'外部',targets:[{id:extra.id,reduction:1}]}});
 const xedit=(id,o)=>{const b=ex.appTransactions.find(x=>x.id===id);return {kind:'upsertTransaction',id,fields:fields({date:b.tradeDate,account:b.brokerAccountId,qty:b.shares,price:b.price,fee:b.fee,tax:b.tax,...o})};};
 assert.throws(()=>buildOperation(ex,who,pid,xedit(extra.id,{qty:50,price:200})),/成本交換/);
 assert.throws(()=>buildOperation(ex,who,pid,xedit('demo-buy-pm',{price:90})),/成本交換/);
 assert.ok(buildOperation(ex,who,pid,xedit(extra.id,{note:'備註可以改'})));
 // Low: deleting a deposit can't leave the account below zero.
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'deleteTransaction',id:'demo-deposit'}),/現金會變成/);
 // Low: renaming another portfolio needs edit rights on that portfolio.
 const shared=structuredClone(raw);shared.portfolios.push({id:'other-p',userId:'someone',name:'別人的帳本'});shared.portfolioMembers.push({id:'m2',portfolioId:'other-p',userId:'review-user',role:'VIEWER'});
 assert.throws(()=>buildOperation(shared,who,pid,{kind:'upsertPortfolio',id:'other-p',fields:{name:'改名'}}),/權限|找不到/);
});
test('Drive import: folder links, keyword matching per account, and settings saved in the ledger',()=>{
 assert.equal(parseFolderId('https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp?usp=sharing'),'1AbCdEfGhIjKlMnOp');
 assert.equal(parseFolderId('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp'),'1AbCdEfGhIjKlMnOp');
 assert.equal(parseFolderId('1AbCdEfGhIjKlMnOp'),'1AbCdEfGhIjKlMnOp');assert.equal(parseFolderId('不是連結'),'');
 const files=[{id:'1',name:'Jack_對帳單_0930.csv',modifiedTime:'2026-09-30T10:00:00Z'},{id:'2',name:'jack_對帳單_1005.csv',modifiedTime:'2026-10-05T10:00:00Z'},{id:'3',name:'penny-1004.csv',modifiedTime:'2026-10-04T10:00:00Z'},{id:'4',name:'jack+penny 合併.csv',modifiedTime:'2026-10-06T10:00:00Z'}];
 const rows=latestByAccount(files,[{id:'a',keyword:'jack'},{id:'b',keyword:'Penny'},{id:'c',keyword:''},{id:'d',keyword:'mary'}]);
 assert.deepEqual(rows.map(r=>[r.account,r.file?.id||null]),[['a','2'],['b','3'],['d',null]],'newest per keyword; a name with two accounts\' keywords is skipped');
 assert.equal(projectLedger(fixture(),who,pid).driveImport.folderId,'1bH_zM8xBiRe0wyhn28B2p7sOukziN1GQ','jack\'s folder is the default until one is saved');
 const raw=fixture(),next=buildOperation(raw,who,pid,{kind:'saveDriveImport',fields:{folderId:'1AbCdEfGhIjKlMnOp',folderName:'券商對帳單',keywords:{'review-a':'jack','review-b':'penny'}}});
 assert.deepEqual(projectLedger(next,who,pid).driveImport,{folderId:'1AbCdEfGhIjKlMnOp',folderName:'券商對帳單',keywords:{'review-a':'jack','review-b':'penny'}});
 assert.equal(next.auditLogs.at(-1).entityType,'drive_import_settings');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'saveDriveImport',fields:{folderId:'bad',keywords:{}}}),/資料夾/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'saveDriveImport',fields:{folderId:'1AbCdEfGhIjKlMnOp',keywords:{'review-a':'Jack','review-b':'jack'}}}),/不一樣/);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'saveDriveImport',fields:{folderId:'1AbCdEfGhIjKlMnOp',keywords:{'nope':'x'}}}),/已改變/);
});
test('Drive import: lists the folder, downloads CSV or exports a Google Sheet, Big5 fallback, clear errors',async()=>{
 const calls=[],big5=new Uint8Array([0xaa,0xd1,0xa6,0x57]);// 股名 in Big5
 const fetcher=async(url,init)=>{calls.push([url,init.headers.Authorization]);
  if(url.includes('/files?'))return {ok:true,json:async()=>({files:[{id:'f1',name:'jack.csv',mimeType:'text/csv',modifiedTime:'2026-10-05T00:00:00Z'}]})};
  if(url.includes('/export?'))return {ok:true,arrayBuffer:async()=>new TextEncoder().encode('股名,日期').buffer};
  if(url.includes('alt=media'))return {ok:true,arrayBuffer:async()=>big5.buffer};
  return {ok:false,status:404,json:async()=>({error:{message:'not found'}})};};
 const files=await listCsvFiles('FOLDER1234567',`tok`,fetcher);assert.equal(files[0].name,'jack.csv');
 assert.match(new URL(calls[0][0]).searchParams.get('q'),/'FOLDER1234567' in parents and trashed=false/);assert.equal(calls[0][1],'Bearer tok');
 assert.equal(await downloadCsv({id:'s1',mimeType:'application/vnd.google-apps.spreadsheet'},'tok',fetcher),'股名,日期');
 assert.equal(await downloadCsv({id:'f1',mimeType:'text/csv'},'tok',fetcher),'股名');
 assert.equal(decodeCsv(new TextEncoder().encode('股名').buffer),'股名');
 await assert.rejects(downloadCsv({id:'big',size:6000000},'tok',fetcher),/5MB/);
 await assert.rejects(listCsvFiles('X1234567890','tok',async()=>({ok:false,status:403,json:async()=>({error:{errors:[{reason:'accessNotConfigured'}],message:'Google Drive API has not been used'}})})),{code:'drive/api-disabled'});
 await assert.rejects(listCsvFiles('X1234567890','tok',async()=>{throw new TypeError('Failed to fetch');}),{code:'unavailable'});
 // The client asks Google for a read-only Drive token with the same account, and retries once when the token has expired.
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'x'}]]),m=mockSdk(docs);let scopes=[],popups=0,listed=0;
 m.sdk[1].GoogleAuthProvider=class{addScope(s){scopes.push(s);}setCustomParameters(){}static credentialFromResult(r){return {accessToken:r.token};}};
 m.sdk[1].reauthenticateWithPopup=async(user)=>{popups++;return {user,token:'t'+popups};};
 const c=await createLedgerClient({}, {sdk:m.sdk,fetcher:async(url,init)=>{listed++;if(listed===2)return {ok:false,status:401,json:async()=>({})};return {ok:true,json:async()=>({files:[{id:'x',name:init.headers.Authorization}]})};}});
 await c.reload();
 assert.equal((await c.driveFiles('FOLDER1234567'))[0].name,'Bearer t1');assert.deepEqual(scopes,[DRIVE_SCOPE]);
 assert.equal((await c.driveFiles('FOLDER1234567'))[0].name,'Bearer t2','an expired token triggers one new Google sign-in');assert.equal(popups,2);
 assert.equal((await c.driveFiles('FOLDER1234567'))[0].name,'Bearer t2','a valid token is reused');assert.equal(popups,2);
});
test('Flags a broker fill imported twice, shows the ledger amount, and removes only the later copy',()=>{
 const raw=fixture(),ex=(id,batch,at,extra={})=>({id,userId:'review-user',portfolioId:pid,brokerId:'broker-yuanta',brokerAccountId:'review-a',securityId:'sec-0050',importBatchId:batch,tradeDate:'2026-09-29',settlementDate:'2026-09-29',side:'BUY',shares:300,price:100,grossAmount:30000,fee:12,tax:0,netAmount:-30012,orderNo:'A2817',createdAt:at,...extra});
 raw.importBatches=[...(raw.importBatches||[]),{id:'b1',portfolioId:pid,brokerAccountId:'review-a',sourceType:'BROKER_CSV',createdAt:'2026-09-29T08:00:00Z'},{id:'b2',portfolioId:pid,brokerAccountId:'review-a',sourceType:'BROKER_CSV',createdAt:'2026-10-02T08:00:00Z'}];
 raw.brokerExecutions=[ex('broker-2026-09-29-BUY-A2817-1','b1','2026-09-29T08:00:00Z',{checksum:'890794548216'}),ex('broker-exec-later','b2','2026-10-02T08:00:00Z',{checksum:'1a2457a',executionNo:''})];
 const m=projectLedger(raw,who,pid),link=m.reconciliation.find(l=>l.tradeDate==='2026-09-29'&&l.side==='BUY');
 assert.equal(link.matchStatus,'PARTIAL_MATCHED');
 assert.equal(link.appNetAmount,-30012);assert.equal(link.brokerNetAmount,-60024);
 assert.deepEqual(link.duplicates.map(d=>[d.id,d.orderNo,d.batch]),[['broker-exec-later','A2817','b2']]);
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'removeDuplicateExecutions',ids:['broker-2026-09-29-BUY-A2817-1']}),/已改變/);
 const next=buildOperation(raw,who,pid,{kind:'removeDuplicateExecutions',ids:['broker-exec-later']}),after=projectLedger(next,who,pid);
 assert.deepEqual(next.brokerExecutions.map(x=>x.id),['broker-2026-09-29-BUY-A2817-1']);
 assert.equal(after.reconciliation.find(l=>l.tradeDate==='2026-09-29'&&l.side==='BUY').matchStatus,'MATCHED');
 assert.deepEqual(next.appTransactions,raw.appTransactions);assert.equal(next.auditLogs.at(-1).action,'DELETE_DUPLICATE_BROKER_EXECUTIONS');
 // The kept copy carries today's checksum so the same CSV is still recognised later; the later batch's counts follow.
 assert.equal(next.brokerExecutions[0].checksum,mobileExecutionChecksum(raw.brokerExecutions[0]));assert.notEqual(next.brokerExecutions[0].checksum,'890794548216');
 assert.deepEqual(next.importBatches.filter(b=>b.id==='b2').map(b=>[b.createdCount,b.duplicateCount]),[[0,1]]);
 // Two equal fills inside one import batch can be real (one order filled twice), so they are never flagged.
 const same=structuredClone(raw);same.brokerExecutions[1].importBatchId='b1';assert.deepEqual(projectLedger(same,who,pid).reconciliation.flatMap(l=>l.duplicates),[]);
 // A different order number, or a fill without one, is never treated as a repeat.
 // (Edited copies: a ledger object is never changed in place once evaluated, see model.js evaluate.)
 const other=structuredClone(raw);other.brokerExecutions[1].orderNo='A2818';assert.deepEqual(projectLedger(other,who,pid).reconciliation.flatMap(l=>l.duplicates),[]);
 const none=structuredClone(raw);none.brokerExecutions.forEach(x=>x.orderNo='');assert.deepEqual(projectLedger(none,who,pid).reconciliation.flatMap(l=>l.duplicates),[]);
 // Missing-in-app rows have no ledger amount; missing-in-broker rows have no broker amount.
 const miss=m.reconciliation.find(l=>l.matchStatus==='MISSING_IN_BROKER');if(miss){assert.equal(miss.brokerNetAmount,null);assert.equal(miss.appNetAmount,miss.allocatedNetAmount);}
});
test('Reconciliation rows carry both sides\' shares and fills for the review sheet',()=>{
 const raw=fixture();raw.importBatches=[...(raw.importBatches||[]),{id:'b1',portfolioId:pid,brokerAccountId:'review-a',sourceType:'BROKER_CSV',createdAt:'2026-09-29T08:00:00Z'}];
 const ex=(id,orderNo)=>({id,userId:'review-user',portfolioId:pid,brokerId:'broker-yuanta',brokerAccountId:'review-a',securityId:'sec-0050',importBatchId:'b1',tradeDate:'2026-09-29',side:'BUY',shares:300,price:100,grossAmount:30000,fee:12,tax:0,netAmount:-30012,orderNo,createdAt:'2026-09-29T08:00:00Z'});
 raw.brokerExecutions=[ex('e1','K1'),ex('e2','K2')];
 const l=projectLedger(raw,who,pid).reconciliation.find(l=>l.tradeDate==='2026-09-29'&&l.side==='BUY');
 assert.equal(l.matchStatus,'PARTIAL_MATCHED');assert.equal(l.appShares,300);assert.equal(l.brokerShares,600);
 assert.deepEqual(l.brokerRows.map(r=>r.orderNo),['K1','K2']);assert.deepEqual(l.appRows.map(r=>r.id),['demo-buy-a']);
 assert.deepEqual(l.duplicates,[]);
});
test('One order filled twice: a later export with fees split differently is caught at import and flagged if already stored',()=>{
 const head='﻿證券對帳單\n股名,日期,成交股數,淨收付金額,買賣別,成交價,成本,手續費,交易稅,委託書號\n';
 const first=head+'元大台灣50,2026/09/29,"379","38,320",現賣,"101.25","38,373","15","38",k00Wt\n元大台灣50,2026/09/29,"121","12,240",現賣,"101.3","12,257","5","12",k00Wt\n';
 const later=head+'元大台灣50,2026/09/29,"379","38,321",現賣,"101.25","38,373","15","37",k00Wt\n元大台灣50,2026/09/29,"121","12,239",現賣,"101.3","12,257","5","13",k00Wt\n';
 const raw=fixture(),one=buildOperation(raw,who,pid,{kind:'importFile',account:'review-a',text:first,filename:'a.csv'});
 const sells=x=>x.brokerExecutions.filter(e=>e.orderNo==='k00Wt');
 assert.equal(sells(one).length,2,'two real fills of one order in one file are both kept');
 assert.deepEqual(projectLedger(one,who,pid).reconciliation.flatMap(l=>l.duplicates),[]);
 const two=buildOperation(one,who,pid,{kind:'importFile',account:'review-a',text:later,filename:'b.csv'});
 assert.equal(sells(two).length,2,'the re-split export adds no copies');
 const b2=projectLedger(two,who,pid).batches.find(b=>b.filename==='b.csv');assert.equal(b2.created,0);assert.equal(b2.duplicate,2);
 // Copies stored before this check (as in A's ledger) are flagged and removable, keeping the first export.
 const legacy=structuredClone(one),later2=buildOperation(fixture(),who,pid,{kind:'importFile',account:'review-a',text:later,filename:'b.csv'});
 legacy.importBatches.push(...later2.importBatches.filter(b=>b.sourceFilename==='b.csv'));legacy.brokerExecutions.push(...sells(later2).map(e=>({...e,createdAt:'2099-01-01T00:00:00Z'})));
 const m=projectLedger(legacy,who,pid),ids=m.reconciliation.flatMap(l=>l.duplicates.map(d=>d.id));
 assert.equal(ids.length,2);
 const fixed=buildOperation(legacy,who,pid,{kind:'removeDuplicateExecutions',ids});
 assert.deepEqual(sells(fixed).map(e=>e.netAmount).sort(),sells(one).map(e=>e.netAmount).sort());
 // A later batch holding more equal fills than an earlier one keeps the extra one.
 const more=structuredClone(legacy);more.brokerExecutions.push({...sells(later2)[1],id:'third',createdAt:'2099-01-01T00:00:01Z'});
 assert.equal(projectLedger(more,who,pid).reconciliation.flatMap(l=>l.duplicates).length,2);
});

test('Save is shown at once and written to the cloud in the background',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),events=[];
 const c=await createLedgerClient({}, {sdk:m.sdk,onSyncChange:e=>events.push(e)});await c.reload();
 const before=c.view().trades.length,next=await c.commit({kind:'upsertTransaction',fields:fields()});
 assert.equal(next.trades.length,before+1);assert.equal(m.writes,0,'returns before the cloud write');assert.equal(c.syncing,true);
 await c.idle();
 assert.ok(m.writes>0);assert.equal(c.syncing,false);assert.equal(events.at(-1).pending,false);assert.equal(events.some(e=>e.error),false);
 const saved=await decodeLedger(docs.get(head+'/chunks/chunk_0').data);assert.equal(saved.appTransactions.length,fixture().appTransactions.length+1);
});
test('Saves made while one is syncing are merged into the next write',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs);
 const run=m.sdk[2].runTransaction;let transactions=0;m.sdk[2].runTransaction=async(db,fn)=>{transactions++;return run(db,fn);};
 const c=await createLedgerClient({}, {sdk:m.sdk});await c.reload();transactions=0;
 await Promise.all(['10:31','10:32','10:33'].map(time=>c.commit({kind:'upsertTransaction',fields:fields({time})})));
 await c.idle();
 assert.ok(transactions<=2,'three quick saves need at most two writes');
 const saved=await decodeLedger(docs.get(head+'/chunks/chunk_0').data);assert.equal(saved.appTransactions.length,fixture().appTransactions.length+3);
});
test('A background save that hits a newer cloud version is reported and the screen goes back to the cloud',async()=>{
 const docs=new Map([[head,{state:fixture(),ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}]]),m=mockSdk(docs),events=[];
 const c=await createLedgerClient({}, {sdk:m.sdk,onSyncChange:e=>events.push(e)});await c.reload();
 const before=c.view().trades.length;docs.get(head).updatedAt='new-from-A';
 const shown=await c.commit({kind:'upsertTransaction',fields:fields()});assert.equal(shown.trades.length,before+1);
 await c.idle();
 const failed=events.find(e=>e.error);assert.equal(failed.error.code,'stockbook/conflict');assert.equal(failed.lost,1);
 assert.equal(m.writes,0,'nothing written over the newer version');
 assert.equal(c.view().trades.length,before,'unsaved trade is no longer shown');assert.equal(c.view().updatedAt,'new-from-A','newest cloud version was reloaded');
});
test('A buy may overdraw cash; a later sell or deposit brings it back, other changes still cannot overdraw',()=>{
 const raw=fixture(),cash0=projectLedger(raw,who,pid).cash['review-a'],qty=Math.ceil((cash0+5000)/100);
 let next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({qty,fee:0})});
 const buy=next.appTransactions.at(-1),after=projectLedger(next,who,pid).cash['review-a'];
 assert.equal(buy.transactionType,'BUY');assert.ok(after<0);assert.equal(Math.round(after),Math.round(cash0-qty*100));
 // Editing the overdrawn buy (same or larger) is also allowed.
 next=buildOperation(next,who,pid,{kind:'upsertTransaction',id:buy.id,fields:fields({qty:qty+10,fee:0})});
 assert.equal(Math.round(projectLedger(next,who,pid).cash['review-a']),Math.round(cash0-(qty+10)*100));
 // A withdrawal while negative is still refused.
 assert.throws(()=>buildOperation(next,who,pid,{kind:'upsertCash',fields:{cashType:'WITHDRAW',account:'review-a',date:taipeiToday(),amount:100,note:''}}),/現金/);
 next=buildOperation(next,who,pid,{kind:'upsertCash',fields:{cashType:'DEPOSIT',account:'review-a',date:taipeiToday(),amount:(qty+10)*100,note:''}});
 assert.ok(projectLedger(next,who,pid).cash['review-a']>0);
});
test('A second borrow may lend the rest of a partly lent lot; lots go to borrows by trade date and keep the tick order',()=>{
 const raw=fixture(),lend=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',borrow:'sell',fee:0,tax:0,price:112,...o})});
 const one=lend(raw,{date:'2026-11-10',qty:50,sources:'demo-buy-pm'}),first=one.appTransactions.at(-1);
 // The default pick (highest price first) puts the partly lent 105 lot first; this used to be refused as if it took the first borrow's shares.
 const two=lend(one,{date:'2026-11-12',qty:100,price:115,sources:'demo-buy-pm,demo-buy-a'}),second=two.appTransactions.at(-1);
 assert.equal(second.sourceInventoryLotId,'demo-buy-pm,demo-buy-a');
 const lent=Object.fromEntries(projectLedger(two,who,pid).cycles.map(c=>[c.id,c.lent.map(x=>[x.id,x.shares])]));
 assert.deepEqual(lent[first.id],[['demo-buy-pm',50]]);
 assert.deepEqual(lent[second.id],[['demo-buy-pm',50],['demo-buy-a',50]]);
 // Tick order is kept: lending from the 100 lot first is stored that way.
 const other=lend(one,{date:'2026-11-12',qty:100,sources:'demo-buy-a,demo-buy-pm'}).appTransactions.at(-1);
 assert.equal(other.sourceInventoryLotId,'demo-buy-a,demo-buy-pm');
 // Still refused when the shares really are not there.
 assert.throws(()=>lend(two,{date:'2026-11-13',qty:200,sources:'demo-buy-a'}),/借出股數/);
});

// Fast start: the ledger this device last read is cached, and an unchanged cloud head skips the chunk download.
function memoryStorage(){const m=new Map();return {getItem:k=>m.has(k)?m.get(k):null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),get size(){return m.size;}};}
async function chunkedDocs(){const payload=await compressLedger(fixture());return new Map([[head,{chunkCount:1,isCompressed:true,ownerUid:who.uid,ownerEmail:who.email,updatedAt:'old'}],[head+'/chunks/chunk_0',{data:payload,index:0,ownerUid:who.uid,updatedAt:'old'}]]);}
function countingSdk(docs){
 const m=mockSdk(docs),reads={tx:0,heads:0},run=m.sdk[2].runTransaction;
 m.sdk[2].runTransaction=async(db,fn)=>{reads.tx++;return run(db,fn);};
 m.sdk[2].getDoc=async key=>{reads.heads++;return {exists:()=>docs.has(key),data:()=>structuredClone(docs.get(key))};};
 return {...m,reads};
}
async function withStorage(run){const prior=globalThis.localStorage;globalThis.localStorage=memoryStorage();try{return await run(globalThis.localStorage);}finally{if(prior===undefined)delete globalThis.localStorage;else globalThis.localStorage=prior;}}
test('A second visit shows the cached ledger at once and skips the chunk download when the cloud head is unchanged',()=>withStorage(async store=>{
 const docs=await chunkedDocs();
 const first=countingSdk(docs),c1=await createLedgerClient({}, {sdk:first.sdk});await c1.reload();
 assert.equal(first.reads.tx,1,'first visit reads the whole ledger');assert.equal(store.size,1,'ledger cached on this device');
 const shown=await cachedLedgerView();assert.equal(shown.uid,who.uid);assert.equal(shown.model.trades.length,c1.view().trades.length);
 const second=countingSdk(docs),c2=await createLedgerClient({}, {sdk:second.sdk});const view=await c2.reload();
 assert.equal(second.reads.heads,1);assert.equal(second.reads.tx,0,'unchanged head: no chunk download');
 assert.equal(view.trades.length,c1.view().trades.length);
 // Saving still checks every chunk against the cloud, then refreshes the cache.
 await c2.commit({kind:'upsertTransaction',fields:fields()},{wait:true});
 const after=await cachedLedgerView();assert.equal(after.model.trades.length,view.trades.length+1);
}));
test('A changed cloud head downloads the full ledger again',()=>withStorage(async()=>{
 const docs=await chunkedDocs(),c1=await createLedgerClient({}, {sdk:countingSdk(docs).sdk});await c1.reload();
 await c1.commit({kind:'upsertTransaction',fields:fields()},{wait:true});
 const before=(await cachedLedgerView()).model.trades.length;
 docs.get(head).updatedAt='new-from-A';
 const m=countingSdk(docs),c2=await createLedgerClient({}, {sdk:m.sdk});await c2.reload();
 assert.equal(m.reads.tx,1,'head changed: full read');assert.equal(c2.view().updatedAt,'new-from-A');assert.equal(c2.view().trades.length,before);
}));
test('A stale cache never overwrites the cloud: changed chunks still refuse the save, and the retry reads the cloud',()=>withStorage(async()=>{
 const docs=await chunkedDocs(),c1=await createLedgerClient({}, {sdk:countingSdk(docs).sdk});await c1.reload();
 const changed=await compressLedger({...fixture(),appTransactions:[]});docs.get(head+'/chunks/chunk_0').data=changed;
 const m=countingSdk(docs),c2=await createLedgerClient({}, {sdk:m.sdk});await c2.reload();assert.equal(m.reads.tx,0,'cache used');
 await assert.rejects(c2.commit({kind:'upsertTransaction',fields:fields()},{wait:true}),{code:'stockbook/conflict'});
 assert.equal(m.writes,0);assert.equal(docs.get(head+'/chunks/chunk_0').data,changed,'cloud untouched');
 assert.equal(c2.view().trades.length,0,'after the refusal B shows the real cloud ledger');
}));
test('Another account, signing out, or a cache-less device never uses the cached ledger',()=>withStorage(async store=>{
 const docs=await chunkedDocs(),c1=await createLedgerClient({}, {sdk:countingSdk(docs).sdk});await c1.reload();
 const otherDocs=new Map([['stockLedgers/'+namespaceFor('other@example.test'),{state:fixture(),ownerUid:'other',ownerEmail:'other@example.test',updatedAt:'x'}]]);
 const other=countingSdk(otherDocs);other.auth.currentUser={uid:'other',email:'other@example.test',emailVerified:true,displayName:''};
 const c2=await createLedgerClient({}, {sdk:other.sdk});await assert.rejects(c2.reload(),/不符/);assert.equal(other.reads.heads,0,'cache of another account is ignored');
 await c1.signOut();assert.equal(store.size,0,'sign-out clears the cache');assert.equal(await cachedLedgerView(),null);
}));
test('Phones restore the signed-in user before loading the Google sign-in frame',async()=>{
 let options=null;class Resolver{get _shouldInitProactively(){return true;}}
 const m=mockSdk(new Map()),auth=m.sdk[1].getAuth();
 m.sdk[1]={...m.sdk[1],browserPopupRedirectResolver:Resolver,indexedDBLocalPersistence:'idb',browserLocalPersistence:'local',browserSessionPersistence:'session',initializeAuth:(_app,o)=>{options=o;return auth;}};
 await createLedgerClient({}, {sdk:m.sdk});
 assert.deepEqual(options.persistence,['idb','local','session'],'same persistence as getAuth: existing sign-ins are kept');
 assert.equal(new options.popupRedirectResolver()._shouldInitProactively,false);
 assert.ok(new options.popupRedirectResolver() instanceof Resolver);
});
test('B loads Firestore Lite',()=>assert.ok(SDK_FILES.some(f=>f.endsWith('/firebase-firestore-lite.js'))&&!SDK_FILES.some(f=>f.endsWith('/firebase-firestore.js'))));
function overdrawThenSell(){
 const raw=fixture(),cash0=projectLedger(raw,who,pid).cash['review-a'],qty=Math.ceil((cash0+5000)/100);
 let next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({qty,fee:0})});
 const negative=projectLedger(next,who,pid).cash['review-a'];assert.ok(negative<0);
 next=buildOperation(next,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',qty,price:110,fee:0,tax:0})});
 const sell=next.appTransactions.at(-1);
 assert.equal(sell.transactionType,'SELL');assert.ok(projectLedger(next,who,pid).cash['review-a']>0);
 return {next,sell,negative,qty};
}
test('A mistaken sell can be deleted even if cash goes back to the earlier negative balance',()=>{
 const {next,sell,negative}=overdrawThenSell();
 const done=buildOperation(next,who,pid,{kind:'deleteTransaction',id:sell.id});
 assert.ok(!done.appTransactions.some(t=>t.id===sell.id));
 assert.equal(Math.round(projectLedger(done,who,pid).cash['review-a']),Math.round(negative));
});
test('A mistaken sell can be edited to fewer shares even if cash goes negative',()=>{
 const {next,sell}=overdrawThenSell();
 const done=buildOperation(next,who,pid,{kind:'upsertTransaction',id:sell.id,fields:fields({type:'sell',qty:10,price:110,fee:0,tax:0})});
 assert.equal(done.appTransactions.find(t=>t.id===sell.id).shares,10);
 assert.ok(projectLedger(done,who,pid).cash['review-a']<0);
});
test('A mistaken borrow sell can be deleted or made smaller even if cash goes back negative',()=>{
 const raw=fixture(),cash0=projectLedger(raw,who,pid).cash['review-a'],qty=Math.ceil((cash0+5000)/100);
 let next=buildOperation(raw,who,pid,{kind:'upsertTransaction',fields:fields({qty,fee:0})});
 const buy=next.appTransactions.at(-1),negative=projectLedger(next,who,pid).cash['review-a'];assert.ok(negative<0);
 next=buildOperation(next,who,pid,{kind:'upsertTransaction',fields:fields({type:'sell',borrow:'sell',qty,price:110,fee:0,tax:0,sources:buy.id})});
 const borrow=next.appTransactions.at(-1);
 assert.equal(borrow.borrowRebuyType,'BORROW_SELL');assert.ok(projectLedger(next,who,pid).cash['review-a']>0);
 const deleted=buildOperation(next,who,pid,{kind:'deleteTransaction',id:borrow.id});
 assert.ok(!deleted.appTransactions.some(t=>t.id===borrow.id));
 assert.equal(Math.round(projectLedger(deleted,who,pid).cash['review-a']),Math.round(negative));
 const smaller=buildOperation(next,who,pid,{kind:'upsertTransaction',id:borrow.id,fields:fields({type:'sell',borrow:'sell',qty:10,price:110,fee:0,tax:0,sources:buy.id})});
 assert.equal(smaller.appTransactions.find(t=>t.id===borrow.id).shares,10);
 assert.ok(projectLedger(smaller,who,pid).cash['review-a']<0);
});
// 當沖: day-trade buys and sells of one account, stock and day offset first (trade time order); the rest is matched normally.
test('當沖 buys and sells offset the same day in time order; the rest becomes inventory or a normal sell',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({dayTrade:'1',fee:0,tax:0,...o})});
 const held=d=>projectLedger(d,who,pid).lots.filter(l=>l.account==='review-a').reduce((s,l)=>s+l.qty,0),start=held(base);
 // Sold first, bought back later the same day: fully offset, no inventory change, no 買回計畫.
 let raw=save(base,{type:'sell',time:'09:10',qty:100,price:105});const sell=raw.appTransactions.at(-1);
 assert.equal(sell.dayTrade,true);assert.equal(sell.linkedBuyTransactionId,'');assert.equal(sell.strategyCategory,'LONG_TERM','the chosen category is kept');
 raw=save(raw,{type:'buy',time:'09:30',qty:100,price:100});
 let m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches[sell.id].map(x=>[x.qty,x.price,x.dayTrade,x.profit]),[[100,100,true,500]]);
 assert.equal(held(raw),start,'the offset buy adds no inventory');
 assert.ok(!m.rebuy.some(r=>r.id===sell.id),'an offset sell waits for no buy-back');
 const t=m.trades.find(x=>x.id===sell.id);assert.equal(t.dayTrade,true);assert.equal(t.dayOffset,100);
 // Two buys, one bigger sell later: the earlier buy is offset first, the later buy keeps the rest as inventory.
 raw=save(base,{type:'buy',time:'09:00',qty:300,price:100,category:''});
 assert.equal(raw.appTransactions.at(-1).strategyCategory,'TRADING','day trades default to 交易部位');
 raw=save(raw,{type:'buy',time:'09:05',qty:200,price:101});const late=raw.appTransactions.at(-1);
 raw=save(raw,{type:'sell',time:'10:00',qty:400,price:103});
 m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches[raw.appTransactions.at(-1).id].map(x=>[x.qty,x.price]),[[300,100],[100,101]]);
 assert.deepEqual(m.lots.filter(l=>l.buyTx===late.id).map(l=>l.qty),[100]);assert.equal(held(raw),start+100);
 // Recorded without times: entry order decides.
 raw=save(base,{type:'buy',time:'',qty:100,price:99});raw=save(raw,{type:'buy',time:'',qty:100,price:98});const second=raw.appTransactions.at(-1);
 raw=save(raw,{type:'sell',time:'',qty:100,price:100});
 assert.deepEqual(projectLedger(raw,who,pid).lots.filter(l=>l.buyTx===second.id).map(l=>l.qty),[100],'the first recorded buy is offset, the second stays');
});
test('當沖 sell beyond the day\'s buys takes inventory (high price first, 調整配對 later) and waits for a buy-back on the rest only',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({dayTrade:'1',fee:0,tax:0,...o})});
 let raw=save(base,{type:'buy',time:'09:00',qty:100,price:100});const buy=raw.appTransactions.at(-1);
 raw=save(raw,{type:'sell',time:'09:20',qty:150,price:104});const sell=raw.appTransactions.at(-1);
 let m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches[sell.id].map(x=>[x.qty,x.price,x.dayTrade]),[[100,100,true],[50,105,false]],'offset first, then the 105 lot (highest price)');
 assert.equal(m.rebuy.find(r=>r.id===sell.id).qty,50,'only the 50 not offset wait for a buy-back');
 // 調整配對 covers only the rest, and the same-day buy is not offered again.
 const options=sellOptions(raw,who,pid,{account:'review-a',code:'sec-0050',date:taipeiToday(),id:sell.id});
 assert.ok(!options.some(o=>o.value===buy.id),'the offset buy is not offered');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'updateMatch',id:sell.id,sources:'demo-buy-a',shares:60}),/1 到 50/);
 const moved=buildOperation(raw,who,pid,{kind:'updateMatch',id:sell.id,sources:'demo-buy-a',shares:50});
 assert.deepEqual(projectLedger(moved,who,pid).matches[sell.id].map(x=>[x.qty,x.price]),[[100,100],[50,100]]);
 // A note edit keeps the chosen matching; changing the shares starts the matching over.
 const noted=buildOperation(moved,who,pid,{kind:'upsertTransaction',id:sell.id,fields:fields({type:'sell',time:'09:20',qty:150,price:104,fee:0,tax:0,note:'改備註',sources:''})});
 assert.equal(noted.appTransactions.find(t=>t.id===sell.id).linkedBuyTransactionId,'demo-buy-a');
 const resized=buildOperation(moved,who,pid,{kind:'upsertTransaction',id:sell.id,fields:fields({type:'sell',time:'09:20',qty:100,price:104,fee:0,tax:0,sources:''})});
 const r=resized.appTransactions.find(t=>t.id===sell.id);assert.equal(r.linkedBuyTransactionId,'');assert.equal(r.dayTrade,true);
 assert.ok(!projectLedger(resized,who,pid).rebuy.some(x=>x.id===sell.id),'now fully offset');
 assert.throws(()=>buildOperation(resized,who,pid,{kind:'updateMatch',id:sell.id,sources:'demo-buy-a'}),/全部沖掉/);
 // Sold first with too little inventory: allowed (the day is not over); the rest is unmatched until a day-trade buy comes.
 raw=save(base,{type:'sell',account:'review-b',time:'09:00',qty:300,price:103});const early=raw.appTransactions.at(-1);
 assert.deepEqual(projectLedger(raw,who,pid).matches[early.id].map(x=>x.qty),[100]);
 raw=save(raw,{type:'buy',account:'review-b',time:'11:00',qty:200,price:101});const cover=raw.appTransactions.at(-1);
 assert.deepEqual(projectLedger(raw,who,pid).matches[early.id].map(x=>[x.qty,x.dayTrade]),[[200,true],[100,false]]);
 // Deleting that buy is allowed even though the sell is left short again.
 const gone=buildOperation(raw,who,pid,{kind:'deleteTransaction',id:cover.id});
 assert.deepEqual(projectLedger(gone,who,pid).matches[early.id].map(x=>x.qty),[100]);
});
test('當沖 never offsets other days, other accounts or normal trades, and cannot also be 買回 or 借券',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({fee:0,tax:0,...o})});
 let raw=save(base,{dayTrade:'1',type:'buy',date:'2026-09-30',qty:100,price:100});
 raw=save(raw,{type:'buy',qty:100,price:100});
 raw=save(raw,{dayTrade:'1',type:'buy',account:'review-b',qty:100,price:100});
 raw=save(raw,{dayTrade:'1',type:'sell',qty:100,price:104});const sell=raw.appTransactions.at(-1);
 const m=projectLedger(raw,who,pid);
 assert.ok(m.matches[sell.id].every(x=>!x.dayTrade),'nothing to offset');assert.equal(m.rebuy.find(r=>r.id===sell.id).qty,100);
 const rebuyId=projectLedger(base,who,pid).rebuy[0].id;
 assert.throws(()=>save(base,{dayTrade:'1',type:'buy',rebuyIds:rebuyId}),/當沖/);
 assert.throws(()=>save(base,{dayTrade:'1',type:'sell',borrow:'sell',sources:'demo-buy-a'}),/當沖/);
 // A normal sell keeps its old behaviour (no dayTrade field).
 const normal=save(base,{type:'sell',qty:10}).appTransactions.at(-1);assert.equal(Object.hasOwn(normal,'dayTrade'),false);
});
test('當沖 sell may tick which day-trade buys it offsets (tick order); only those are offset, the rest is matched normally',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({dayTrade:'1',fee:0,tax:0,...o})});
 let raw=save(base,{type:'buy',time:'09:00',qty:100,price:100});const a=raw.appTransactions.at(-1);
 raw=save(raw,{type:'buy',time:'09:05',qty:100,price:102});const b=raw.appTransactions.at(-1);
 raw=save(raw,{type:'buy',time:'09:10',qty:100,price:101});const c=raw.appTransactions.at(-1);
 assert.deepEqual(dayTradeOptions(raw,who,pid,{account:'review-a',code:'sec-0050',date:taipeiToday()}).map(o=>[o.id,o.free]),[[a.id,100],[b.id,100],[c.id,100]]);
 // Ticked c then b for 150 shares: c fully, then 50 of b; a stays as inventory.
 raw=save(raw,{type:'sell',time:'10:00',qty:150,price:103,dayPicks:c.id+','+b.id});const s1=raw.appTransactions.at(-1);
 assert.equal(s1.dayTradeBuyIds,c.id+','+b.id);
 let m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches[s1.id].map(x=>[x.qty,x.price,x.dayTrade]),[[100,101,true],[50,102,true]]);
 // An unticked sell (even an earlier one) uses what the ticked sells left, in time order.
 raw=save(raw,{type:'sell',time:'09:30',qty:120,price:104});const s2=raw.appTransactions.at(-1);
 m=projectLedger(raw,who,pid);
 assert.deepEqual(m.matches[s1.id].map(x=>[x.qty,x.price]),[[100,101],[50,102]],'ticked sells go first');
 assert.deepEqual(m.matches[s2.id].map(x=>[x.qty,x.price,x.dayTrade]),[[100,100,true],[20,102,true]]);
 assert.equal(m.lots.filter(l=>[a.id,b.id,c.id].includes(l.buyTx)).reduce((n,l)=>n+l.qty,0),30);
 // Ticking fewer shares than sold: the rest is matched to inventory, not to other day-trade buys.
 let r2=save(base,{type:'buy',time:'09:00',qty:100,price:100});const d=r2.appTransactions.at(-1);
 r2=save(r2,{type:'buy',time:'09:05',qty:100,price:99});const e=r2.appTransactions.at(-1);
 r2=save(r2,{type:'sell',time:'10:00',qty:150,price:103,dayPicks:e.id});const s3=r2.appTransactions.at(-1);
 assert.deepEqual(projectLedger(r2,who,pid).matches[s3.id].map(x=>[x.qty,x.price,x.dayTrade]),[[100,99,true],[50,105,false]]);
 assert.equal(projectLedger(r2,who,pid).rebuy.find(x=>x.id===s3.id).qty,50);
 // Editing the ticks re-offsets; a buy of another day or a normal buy cannot be ticked.
 const re=buildOperation(r2,who,pid,{kind:'upsertTransaction',id:s3.id,fields:fields({type:'sell',time:'10:00',qty:150,price:103,fee:0,tax:0,dayPicks:d.id+','+e.id})});
 assert.deepEqual(projectLedger(re,who,pid).matches[s3.id].map(x=>[x.qty,x.price]),[[100,100],[50,99]]);
 assert.throws(()=>save(r2,{type:'sell',qty:10,price:103,dayPicks:'demo-buy-a'}),/當沖買進/);
 assert.throws(()=>save(r2,{type:'sell',qty:10,price:103,dayPicks:e.id+','+e.id}),/當沖買進/);
});
test('當沖 sell rest can become a 借券賣出 lent from own lots (tick order); the offset part stays a day trade',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({dayTrade:'1',...o})});
 let raw=save(base,{type:'buy',time:'09:00',qty:100,price:100,fee:10,tax:0});
 raw=save(raw,{type:'sell',time:'10:00',qty:150,price:104,fee:15,tax:30});const sell=raw.appTransactions.at(-1);
 const view=dayTradeBorrowOptions(raw,who,pid,sell.id);
 assert.equal(view.rest,50);assert.equal(view.offset,100);
 assert.deepEqual(view.options.map(o=>[o.value,o.shares]),[['demo-buy-pm',100],['demo-buy-a',200]],'own lots, with the shares the rest had matched given back');
 assert.throws(()=>buildOperation(raw,who,pid,{kind:'dayTradeToBorrow',id:sell.id,sources:''}),/勾選/);
 const done=buildOperation(raw,who,pid,{kind:'dayTradeToBorrow',id:sell.id,sources:'demo-buy-a,demo-buy-pm'});
 const kept=done.appTransactions.find(t=>t.id===sell.id),lent=done.appTransactions.at(-1);
 assert.deepEqual([kept.shares,kept.fee,kept.tax,kept.dayTrade],[100,10,20,true]);
 assert.deepEqual([lent.borrowRebuyType,lent.shares,lent.fee,lent.tax,lent.price,lent.sourceInventoryLotId],['BORROW_SELL',50,5,10,104,'demo-buy-a,demo-buy-pm']);
 const m=projectLedger(done,who,pid);
 assert.deepEqual(m.matches[sell.id].map(x=>[x.qty,x.dayTrade]),[[100,true]]);
 assert.ok(!m.rebuy.some(r=>r.id===sell.id),'no buy-back plan any more');
 assert.equal(m.cycles.find(c=>c.id===lent.id).remaining,50,'waits for a 借券回補 instead');
 assert.equal(m.cash['review-a'],projectLedger(raw,who,pid).cash['review-a'],'cash is unchanged');
 // Nothing offset: the whole sell becomes the borrow; fully offset: nothing to convert.
 const alone=save(base,{type:'sell',time:'10:00',qty:50,price:104,fee:0,tax:0}),s2=alone.appTransactions.at(-1);
 const all=buildOperation(alone,who,pid,{kind:'dayTradeToBorrow',id:s2.id,sources:'demo-buy-a'});
 assert.ok(!all.appTransactions.some(t=>t.id===s2.id));assert.equal(all.appTransactions.at(-1).shares,50);
 const full=save(save(base,{type:'buy',qty:50,price:100,fee:0,tax:0}),{type:'sell',qty:50,price:101,fee:0,tax:0});
 assert.throws(()=>buildOperation(full,who,pid,{kind:'dayTradeToBorrow',id:full.appTransactions.at(-1).id,sources:'demo-buy-a'}),/全部沖掉/);
 assert.throws(()=>buildOperation(base,who,pid,{kind:'dayTradeToBorrow',id:'demo-sell-am',sources:'demo-buy-a'}),/只有當沖賣出/);
});
test('當沖 buy recorded after the sells may tick which day-trade sells it offsets (tick order); its rest stays as inventory',()=>{
 const base=fixture(),save=(r,o)=>buildOperation(r,who,pid,{kind:'upsertTransaction',fields:fields({dayTrade:'1',fee:0,tax:0,...o})});
 let raw=save(base,{type:'sell',time:'09:00',qty:100,price:105});const a=raw.appTransactions.at(-1);
 raw=save(raw,{type:'sell',time:'09:10',qty:100,price:103});const b=raw.appTransactions.at(-1);
 assert.deepEqual(dayTradeOptions(raw,who,pid,{type:'buy',account:'review-a',code:'sec-0050',date:taipeiToday()}).map(o=>[o.id,o.free]),[[a.id,100],[b.id,100]]);
 // Untouched: time order, so the first sell is offset.
 const plain=save(raw,{type:'buy',time:'09:30',qty:100,price:100});
 assert.ok(projectLedger(plain,who,pid).matches[a.id].every(x=>x.dayTrade));
 // Ticked the second sell, buying 150: that sell is offset, the first matches inventory, the extra 50 stay as inventory.
 const ticked=save(raw,{type:'buy',time:'09:30',qty:150,price:100,dayPicks:b.id}),buy=ticked.appTransactions.at(-1);
 assert.equal(buy.dayTradeSellIds,b.id);
 const m=projectLedger(ticked,who,pid);
 assert.deepEqual(m.matches[b.id].map(x=>[x.qty,x.price,x.dayTrade]),[[100,100,true]]);
 assert.ok(m.matches[a.id].every(x=>!x.dayTrade),'the unticked sell is not offset by a buy that has ticks');
 assert.deepEqual(m.lots.filter(l=>l.buyTx===buy.id).map(l=>l.qty),[50]);
 assert.equal(m.trades.find(t=>t.id===buy.id).dayPicks,b.id);
 assert.deepEqual(dayTradeOptions(ticked,who,pid,{type:'buy',id:buy.id,account:'review-a',code:'sec-0050',date:taipeiToday()}).map(o=>[o.id,o.free]),[[a.id,100],[b.id,100]],'this buy\'s own offset counts as free while editing it');
 // Editing the buy's ticks re-offsets; a normal sell cannot be ticked.
 const re=buildOperation(ticked,who,pid,{kind:'upsertTransaction',id:buy.id,fields:fields({type:'buy',time:'09:30',qty:150,price:100,fee:0,tax:0,dayPicks:a.id+','+b.id})});
 assert.deepEqual([a.id,b.id].map(id=>projectLedger(re,who,pid).matches[id].filter(x=>x.dayTrade).reduce((n,x)=>n+x.qty,0)),[100,50]);
 assert.throws(()=>save(raw,{type:'buy',qty:10,price:100,dayPicks:'demo-sell-am'}),/當沖賣出/);
 // A sell with its own ticks keeps them: a buy ticking it does not add to it.
 let r3=save(base,{type:'buy',time:'09:00',qty:100,price:100});const own=r3.appTransactions.at(-1);
 r3=save(r3,{type:'sell',time:'09:10',qty:50,price:103,dayPicks:own.id});const s3=r3.appTransactions.at(-1);
 r3=save(r3,{type:'buy',time:'09:20',qty:100,price:99,dayPicks:s3.id});
 assert.deepEqual(projectLedger(r3,who,pid).matches[s3.id].map(x=>[x.qty,x.price]),[[50,100]]);
});

// Switching away mid-sync: phones pause the page, and the running write may never answer or may lose its answer.
// Unsent changes are kept on the phone (outbox) and resent; a write that did reach the cloud is not sent twice.
function fakePage(){const t=new EventTarget();t.visibilityState='visible';t.set=v=>{t.visibilityState=v;t.dispatchEvent(new Event('visibilitychange'));};return t;}
const fast={write:2000,resume:5,retry:5};
const OUTBOX='stockbook-b-outbox-v1';
async function savedTrades(docs){return (await decodeLedger(docs.get(head+'/chunks/chunk_0').data)).appTransactions.length;}
async function phone(docs,extra={}){const m=mockSdk(docs),events=[],page=fakePage(),win=new EventTarget();const c=await createLedgerClient({}, {sdk:m.sdk,page,win,timing:fast,onSyncChange:e=>events.push(e),...extra});await c.reload();return {m,c,events,page,win,run:m.sdk[2].runTransaction,set tx(f){m.sdk[2].runTransaction=f;}};}
test('A write that never answers after switching apps is given up on when the page is back, then resent once',()=>withStorage(async store=>{
 const docs=await chunkedDocs(),p=await phone(docs);let calls=0;
 p.tx=async(db,fn)=>{if(++calls===1){p.page.set('hidden');return new Promise(()=>{});}return p.run(db,fn);};
 const before=p.c.view().trades.length;await p.c.commit({kind:'upsertTransaction',fields:fields()});
 assert.ok(store.getItem(OUTBOX),'unsent change kept on the phone');
 await new Promise(r=>setTimeout(r,30));assert.equal(p.c.syncing,true,'still waiting while the app is in the background');
 p.page.set('visible');await p.c.idle();
 assert.equal(p.events.some(e=>e.error),false);assert.equal(p.c.syncing,false);
 assert.equal(await savedTrades(docs),fixture().appTransactions.length+1);assert.equal(p.c.view().trades.length,before+1);
 assert.equal(store.getItem(OUTBOX),null,'outbox cleared once the cloud has it');
}));
test('A write that reached the cloud but lost its answer is not saved twice',()=>withStorage(async()=>{
 const docs=await chunkedDocs(),p=await phone(docs);let calls=0;
 p.tx=async(db,fn)=>{const v=await p.run(db,fn);if(++calls===1)throw Object.assign(new Error('Fetch failed'),{code:'unavailable'});return v;};
 const before=p.c.view().trades.length;await p.c.commit({kind:'upsertTransaction',fields:fields()});await p.c.idle();
 assert.equal(p.events.some(e=>e.error),false);assert.equal(await savedTrades(docs),fixture().appTransactions.length+1,'saved exactly once');
 assert.equal(p.c.view().trades.length,before+1);
 await p.c.commit({kind:'upsertTransaction',fields:fields({time:'10:40'})},{wait:true});
 assert.equal(await savedTrades(docs),fixture().appTransactions.length+2,'later saves still work');
}));
test('A page closed before its save was sent sends it on the next visit, unless A changed the ledger meanwhile',()=>withStorage(async store=>{
 for(const changedByA of [false,true]){
  store.removeItem(OUTBOX);store.removeItem('stockbook-b-ledger-cache-v1');
  const docs=await chunkedDocs(),first=await phone(docs);
  first.tx=()=>new Promise(()=>{}); // the phone closes the page before the write answers
  await first.c.commit({kind:'upsertTransaction',fields:fields()});
  assert.ok(store.getItem(OUTBOX));assert.equal(await savedTrades(docs),fixture().appTransactions.length);
  const shown=first.c.view().trades.length;await first.c.signOut().catch(()=>{});store.setItem(OUTBOX,store.getItem(OUTBOX)); // page gone
  if(changedByA)docs.get(head).updatedAt='new-from-A';
  const next=await phone(docs);await next.c.idle();
  if(!changedByA){
   assert.equal(next.c.view().trades.length,shown,'unsent change shown again');
   assert.equal(await savedTrades(docs),fixture().appTransactions.length+1);assert.equal(next.events.some(e=>e.error),false);
  }else{
   assert.equal(next.m.writes,0,'nothing written over A');assert.equal(next.events.find(e=>e.error)?.lost,1,'the dropped change is reported');
   assert.equal(next.c.view().updatedAt,'new-from-A');
  }
  assert.equal(store.getItem(OUTBOX),null);
 }
}));
test('Offline: the change stays on screen and is sent when the connection comes back',()=>withStorage(async()=>{
 const docs=await chunkedDocs(),p=await phone(docs,{timing:{...fast,retry:60000}});let online=false;
 p.tx=async(db,fn)=>{if(!online)throw Object.assign(new Error('Fetch failed'),{code:'unavailable'});return p.run(db,fn);};
 const before=p.c.view().trades.length;await p.c.commit({kind:'upsertTransaction',fields:fields()});
 await new Promise(r=>setTimeout(r,30));
 assert.equal(p.c.waiting,true);assert.ok(p.events.some(e=>e.waiting));assert.equal(p.c.view().trades.length,before+1,'still shown');assert.equal(p.m.writes,0);
 await assert.rejects(p.c.reload(),/沒同步/);
 online=true;p.win.dispatchEvent(new Event('online'));await p.c.idle();
 assert.equal(p.c.waiting,false);assert.equal(p.events.some(e=>e.error),false);assert.equal(await savedTrades(docs),fixture().appTransactions.length+1);
}));
test('0050 benchmark computes passive vs active average costs, handles non-positive net contribution, and includes them in PDF',()=>{
 const raw=fixture(),before=JSON.stringify(raw),r=reportView(raw,who,pid);
 const b=r.model.benchmark,net=b.cumulativeDeposit-b.cumulativeWithdraw;
 assert.equal(b.netContribution,net);
 assert.ok(net>0&&b.passiveShares>0&&b.operationEquivalentShares>0);
 assert.ok(Math.abs(b.passiveAverageCost-net/b.passiveShares)<1e-9);
 assert.ok(Math.abs(b.activeAverageCost-net/b.operationEquivalentShares)<1e-9);
 assert.ok(Math.abs(b.averageCostDiff-(b.activeAverageCost-b.passiveAverageCost))<1e-9);
 const pdf=reportPdf(raw,who,pid);
 assert.match(pdf.html,/不操作平均成本/);assert.match(pdf.html,/我操作平均成本/);
 assert.equal(JSON.stringify(raw),before);
 // Heavy withdrawal after a profitable trade makes netContribution <= 0 while cash stays >= 0: average costs must return null.
 let ledger=starterLedger(who,{portfolioName:'出金負淨投入'});
 const tPid=ledger.portfolios[0].id,acct=ledger.brokerAccounts[0].id,day=taipeiToday();
 ledger=buildOperation(ledger,who,tPid,{kind:'upsertCash',fields:{cashType:'deposit',account:acct,date:day,amount:'50000'},benchmark:{benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:100,benchmarkPriceSource:'TEST',benchmarkPriceDate:day}});
 ledger=buildOperation(ledger,who,tPid,{kind:'upsertCash',fields:{cashType:'dividend',account:acct,date:day,amount:'20000'}});
 ledger=buildOperation(ledger,who,tPid,{kind:'upsertCash',fields:{cashType:'withdraw',account:acct,date:day,amount:'60000'},benchmark:{benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:100,benchmarkPriceSource:'TEST',benchmarkPriceDate:day}});
 const rw=reportView(ledger,who,tPid);
 assert.ok(rw.model.benchmark.netContribution<0);
 assert.equal(rw.model.benchmark.passiveAverageCost,null);
 assert.equal(rw.model.benchmark.activeAverageCost,null);
 assert.equal(rw.model.benchmark.averageCostDiff,null);
});
test('Live benchmark overlay overrides same-day trade prices without touching dailyRows or mutating ledger, and includes 0050 when sold out',()=>{
 const todayStr=taipeiToday();
 let raw=starterLedger(who,{portfolioName:'即時比對測試'});
 const testPid=raw.portfolios[0].id,acct=raw.brokerAccounts[0].id;
 raw=buildOperation(raw,who,testPid,{kind:'createSecurity',fields:{symbol:'00631L',name:'元大台灣50正2',market:'TW',assetType:'ETF'}});
 raw=buildOperation(raw,who,testPid,{kind:'createSecurity',fields:{symbol:'00679B',name:'元大美債20年',market:'TW',assetType:'BOND'}});
 raw=buildOperation(raw,who,testPid,{kind:'createSecurity',fields:{symbol:'2330',name:'台積電',market:'TW',assetType:'STOCK'}});
 const secId=(sym)=>raw.securities.find((s)=>s.symbol===sym).id;
 const idL2=secId('00631L'),idBond=secId('00679B'),id2330=secId('2330');
 raw=buildOperation(raw,who,testPid,{kind:'upsertCash',fields:{cashType:'deposit',account:acct,date:todayStr,amount:'100000'},benchmark:{benchmarkSecurityId:'sec-0050',benchmarkSymbol:'0050',benchmarkPrice:100,benchmarkPriceSource:'TEST_OPEN',benchmarkPriceDate:todayStr}});
 raw=buildOperation(raw,who,testPid,{kind:'upsertTransaction',fields:{type:'buy',account:acct,code:'sec-0050',date:todayStr,qty:200,price:100,fee:0,tax:0}});
 raw=buildOperation(raw,who,testPid,{kind:'upsertTransaction',fields:{type:'sell',account:acct,code:'sec-0050',date:todayStr,qty:200,price:100,fee:0,tax:0}});
 raw=buildOperation(raw,who,testPid,{kind:'upsertTransaction',fields:{type:'buy',account:acct,code:idL2,date:todayStr,qty:500,price:40,fee:0,tax:0}});
 raw=buildOperation(raw,who,testPid,{kind:'upsertTransaction',fields:{type:'buy',account:acct,code:idBond,date:todayStr,qty:400,price:25,fee:0,tax:0}});
 raw=buildOperation(raw,who,testPid,{kind:'upsertTransaction',fields:{type:'buy',account:acct,code:id2330,date:todayStr,qty:10,price:1000,fee:0,tax:0}});
 const before=JSON.stringify(raw);
 const model=projectLedger(raw,who,testPid),baseBench=reportView(raw,who,testPid).model.benchmark;
 assert.equal(baseBench.actualShares,0,'0050 was completely sold');
 const targets=benchmarkQuoteTargetIds(baseBench,model.stocks);
 assert.deepEqual(new Set(targets),new Set(['sec-0050',idL2,idBond,id2330]),'always includes 0050 even when actualShares === 0');
 // Parity invariant with empty live quotes and empty fallback
 const unchanged=applyLiveBenchmarkQuotes(baseBench,{},{});
 assert.equal(unchanged.isLiveComparison,false);
 assert.equal(unchanged.reportPrice,baseBench.reportPrice);
 assert.equal(unchanged.operationEquivalentShares,baseBench.operationEquivalentShares);
 assert.equal(unchanged.excessShares,baseBench.excessShares);
 assert.equal(unchanged.excessValue,baseBench.excessValue);
 assert.equal(unchanged.activeAverageCost,baseBench.activeAverageCost);
 // Intraday live quote on 0050 (115 vs same-day trade 100) + 00631L (50 vs 40)
 const dailyBefore=JSON.stringify(baseBench.dailyRows);
 const live=applyLiveBenchmarkQuotes(baseBench,{
  'sec-0050':{price:115,source:'YAHOO_FINANCE',quoteTime:'2026-12-16T04:00:00Z'},
  [idL2]:{price:50,source:'TWSE_SNAPSHOT',quoteTime:'2026-12-16T04:05:00Z'}
 });
 assert.equal(live.isLiveComparison,true);
 assert.equal(live.reportPrice,115);
 assert.equal(live.liveQuoteCount,2);
 assert.equal(live.totalQuoteTargets,4);
 assert.equal(live.liveQuoteTime,'2026-12-16T04:05:00Z');
 assert.equal(live.cash,60000);
 assert.equal(live.otherInventoryValue,500*50+400*25+10*1000); // 45000
 assert.ok(Math.abs(live.cashEquivalentShares-60000/115)<1e-9);
 assert.ok(Math.abs(live.operationEquivalentShares-(60000+45000)/115)<1e-9);
 assert.ok(Math.abs(live.activeAverageCost-100000/live.operationEquivalentShares)<1e-9);
 assert.equal(JSON.stringify(live.dailyRows),dailyBefore,'historical dailyRows must remain untouched');
 assert.equal(JSON.stringify(raw),before,'raw ledger must never be mutated');
 // Fallback quotes: same-day/newer saved quote overrides trade price; stale quote before reportDate does not
 const sameDayFb=applyLiveBenchmarkQuotes(baseBench,{},{fallbackQuotesById:{'sec-0050':{price:112,source:'YAHOO_FINANCE',sourceDate:todayStr}}});
 assert.equal(sameDayFb.isLiveComparison,false);
 assert.equal(sameDayFb.reportPrice,112);
 const staleFb=applyLiveBenchmarkQuotes(baseBench,{},{fallbackQuotesById:{'sec-0050':{price:88,source:'YAHOO_FINANCE',sourceDate:'2020-01-01'}}});
 assert.equal(staleFb.reportPrice,baseBench.reportPrice);
});
test('0050 scenario slider simulates conservative vs equity-linked modes, clamps leveraged crash at 0, and solves exact breakeven',()=>{
 const snap={
  securityId:'sec-0050',symbol:'0050',name:'元大台灣50',reportPrice:100,
  cumulativeDeposit:100000,cumulativeWithdraw:0,netContribution:100000,
  passiveShares:1000,cash:10000,
  positions:[
   {securityId:'sec-0050',symbol:'0050',name:'元大台灣50',assetType:'ETF',shares:200,price:100,value:20000,isBenchmark:true},
   {securityId:'sec-00631l',symbol:'00631L',name:'元大台灣50正2',assetType:'ETF',shares:1000,price:30,value:30000,isBenchmark:false},
   {securityId:'sec-2330',symbol:'2330',name:'台積電',assetType:'STOCK',shares:20,price:1000,value:20000,isBenchmark:false},
   {securityId:'sec-00679b',symbol:'00679B',name:'元大美債20年',assetType:'BOND',shares:800,price:25,value:20000,isBenchmark:false}
  ]
 };
 // Active at 0%: 20k (0050) + 30k (2x) + 20k (2330) + 20k (bond) + 10k (cash) = 100k; passive = 100k
 const live=applyLiveBenchmarkQuotes({...snap,actualShares:200,passiveAverageCost:100,activeAverageCost:100,operationEquivalentShares:1000});
 const sim0=simulate0050Scenario(live,0,'conservative');
 assert.equal(sim0.activeValue,live.activeValue);assert.equal(sim0.passiveValue,live.passiveValue);
 assert.equal(sim0.diffValue,0);assert.equal(sim0.diffShares,0);
 assert.equal(sim0.activeAverageCost,100);assert.equal(sim0.passiveAverageCost,100);
 // Conservative +20%: 0050 -> 24k, 00631L (+40%) -> 42k, 2330 fixed 20k, bond fixed 20k, cash 10k => 116k vs passive 120k
 const consUp=simulate0050Scenario(live,20,'conservative');
 assert.equal(consUp.simulatedPrice,120);
 assert.equal(consUp.activeValue,116000);assert.equal(consUp.passiveValue,120000);
 assert.equal(consUp.diffValue,-4000);
 // Equity-linked +20%: 2330 also moves +20% -> 24k, so active = 120k vs passive 120k
 const linkUp=simulate0050Scenario(live,20,'equity_linked');
 assert.equal(linkUp.activeValue,120000);assert.equal(linkUp.passiveValue,120000);
 assert.equal(linkUp.diffValue,0);
 // Extreme crash -60%: 2x ETF (1 + 2*(-0.6) = -0.2) must floor at 0, never negative
 const crash=simulate0050Scenario(live,-60,'conservative');
 assert.equal(crash.simulatedPrice,40);
 assert.equal(crash.activeValue,20000*0.4+0+20000+20000+10000); // 58000
 assert.equal(crash.passiveValue,40000);
 assert.equal(crash.diffValue,18000);
 // Breakeven solver: test non-trivial case where active leads when market drops or rises
 const skewed={
  ...live,
  cash:30000,
  positions:[
   {securityId:'sec-0050',symbol:'0050',name:'元大台灣50',assetType:'ETF',shares:200,price:100,value:20000,isBenchmark:true},
   {securityId:'sec-00631l',symbol:'00631L',name:'元大台灣50正2',assetType:'ETF',shares:2000,price:30,value:60000,isBenchmark:false}
  ]
 };
 // Active = 20k (1x) + 60k (2x) + 30k (cash) = 110k (beta exposure 140k). Passive = 100k (beta 100k).
 // Crossover at 110k + 140k*r = 100k + 100k*r => 40k*r = -10k => r = -0.25 (-25%, price 75).
 const skewedLive=applyLiveBenchmarkQuotes({...skewed,actualShares:200});
 const check=simulate0050Scenario(skewedLive,0,'conservative');
 assert.ok(check.breakeven,'breakeven exists');
 assert.ok(Math.abs(check.breakeven.changePct-(-25))<1e-6);
 assert.ok(Math.abs(check.breakeven.price-75)<1e-6);
 const atBreak=simulate0050Scenario(skewedLive,check.breakeven.changePct,'conservative');
 assert.ok(Math.abs(atBreak.diffValue)<1e-6);
});

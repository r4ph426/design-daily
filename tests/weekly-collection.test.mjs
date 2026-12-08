import test from 'node:test';
import assert from 'node:assert/strict';
import {extractNewsletterArticles,publicArticleUrl,unwrapNewsletterUrl} from '../scripts/lib/newsletter.mjs';
import {readNewsletterInbox} from '../scripts/daily-crawl.mjs';
import {assessCrawlHealth,currentEditorialEvidence,editorialEvidence,inspectWeeklyCandidates,selectWeeklyCandidates,validateCurrentEdition} from '../scripts/lib/weekly-collection.mjs';
import {applyWeeklyReview,articleText,mergeInventory,passages,weeklySchemaForSources} from '../scripts/lib/weekly.mjs';

const now=new Date('2026-12-08T11:00:00Z');
const message=(html,plain='')=>({id:'private-message-id',internalDate:String(now.getTime()),payload:{headers:[{name:'From',value:'Design Digest <private@example.com>'},{name:'Subject',value:'Private newsletter subject'}],mimeType:'multipart/alternative',parts:[{mimeType:'text/html',body:{data:Buffer.from(html).toString('base64url')}},{mimeType:'text/plain',body:{data:Buffer.from(plain).toString('base64url')}}]}});
const source=(url='https://one.example/article',extra={})=>({url,id:url,title:'Design system study',source:new URL(url).hostname,sourceKind:'web crawl',publishedAt:'2026-12-07T08:00:00Z',firstCollectedAt:now.toISOString(),...extra});
const article='<html><title>A public design article</title><article>'+('A public study discusses concrete design decisions and their consequences. '.repeat(15))+'</article></html>';

test('newsletter articles include all editorial links and ignore CSS, forwarding and unsubscribe controls',()=>{
  const m=message('<link href="https://fonts.googleapis.com/css?family=Inter"><a href="https://us5.forward-to-friend.com/forward?e=private">Forward to a friend</a><a href="https://one.example/design?utm_source=mail&id=7">Designing Google for the AI Era</a><a href="https://two.example/drift">Prevent design system drift</a><a href="https://one.example/unsubscribe?token=private">Unsubscribe</a>');
  const items=extractNewsletterArticles(m);
  assert.equal(items.length,2);assert.equal(items[0].url,'https://one.example/design?id=7');
  assert.equal(items[0].publishedAt,null);assert.equal(items[0].discoveredAt,now.toISOString());
  assert.equal(items[0].sourceKind,'newsletter inbox');assert.ok(!JSON.stringify(items).includes('private-message-id'));
});
test('plain text destinations complement tracked HTML links without reintroducing footer actions',()=>{
  const m=message('<a href="https://us.list-manage.com/track?id=article&e=private">A design article</a>', 'A design article (https://author.example/posts/design)\nUnsubscribe https://us.list-manage.com/unsubscribe?e=private\nForward to a friend https://us5.forward-to-friend.com/forward');
  const items=extractNewsletterArticles(m);assert.equal(items.length,2);assert.ok(items.some(s=>s.url==='https://author.example/posts/design'));
  assert.ok(!items.some(s=>/unsubscribe|forward/.test(s.url)));
});
test('transparent redirect envelopes unwrap safely and final URLs remove recipient tokens',()=>{
  const encoded=Buffer.from(JSON.stringify({e:'https://author.example/post?token=secret&r=recipient&id=42'})).toString('base64url');
  assert.equal(publicArticleUrl(unwrapNewsletterUrl(`https://substack.com/redirect/2/${encoded}`)),'https://author.example/post?id=42');
  assert.equal(publicArticleUrl('http://127.0.0.1/private'),'');
  assert.equal(publicArticleUrl('https://one.example/preferences?email=private'),'');
  assert.equal(publicArticleUrl('https://fonts.googleapis.com/css2?family=Inter'),'');
});
test('Gmail collection verifies account, paginates completely and hydrates attachment-backed text',async()=>{
  const calls=[],diagnostics={};
  const request=async path=>{
    calls.push(path);
    if(path==='profile')return {emailAddress:'newsforrapha@gmail.com'};
    if(path.startsWith('messages?q='))return path.includes('pageToken=next')?{messages:[{id:'b'}]}:{messages:[{id:'a'}],nextPageToken:'next'};
    if(path==='messages/a?format=full')return {...message(''),payload:{...message('').payload,mimeType:'text/html',parts:[],body:{attachmentId:'text-part'}}};
    if(path==='messages/a/attachments/text-part')return {data:Buffer.from('<a href="https://one.example/a">Design A</a>').toString('base64url')};
    return message('<a href="https://two.example/b">Design B</a>');
  };
  const items=await readNewsletterInbox({articles:true,diagnostics,request,token:async()=> 'not-logged'});
  assert.equal(items.length,2);assert.equal(diagnostics.messages,2);assert.equal(diagnostics.articleLinks,2);
  assert.ok(calls.some(s=>s.includes('pageToken=next')));assert.ok(calls.some(s=>s.includes('/attachments/')));
  const denied=[];await assert.rejects(()=>readNewsletterInbox({request:async p=>{denied.push(p);return {emailAddress:'another@example.com'};},token:async()=>''}),/does not match/);assert.deepEqual(denied,['profile']);
});
test('bounded inspection resolves transient tracking URLs but never persists them as evidence',async()=>{
  const tracked=source('https://us.list-manage.com/click?e=secret',{sourceKind:'newsletter inbox',publishedAt:null,dateKnown:false,discoveredAt:now.toISOString()});
  const requests=[];
  const {verified}=await inspectWeeklyCandidates([tracked],{now,request:async url=>{requests.push(url);return {url:requests.length===1?'https://author.example/article?jwt_token=private&_bhlid=recipient&utm_source=email':'https://author.example/article',text:article};}});
  assert.deepEqual(requests,[tracked.url,'https://author.example/article']);
  assert.equal(verified[0].url,'https://author.example/article');assert.equal(verified[0].publishedAt,null);
  assert.ok(verified[0].discoveryKinds.includes('newsletter inbox'));assert.ok(!JSON.stringify(verified).includes('secret'));assert.ok(!JSON.stringify(verified).includes('token=private'));
});
test('inspection reads publication metadata regardless of attribute order and does not use receipt dates',async()=>{
  const {verified}=await inspectWeeklyCandidates([source(undefined,{sourceKind:'newsletter inbox',publishedAt:null,discoveredAt:now.toISOString()})],{request:async()=>({url:'https://one.example/article',text:article.replace('<article>','<meta content="2026-11-01T10:00:00Z" property="article:published_time"><article>')})});
  assert.equal(verified[0].publishedAt,'2026-11-01T10:00:00.000Z');
});
test('article extraction supports explicit legacy article metadata and structured article bodies, not homepage chrome',()=>{
  assert.equal(articleText('<html><body><nav>Navigation</nav>Only a homepage</body></html>'),'');
  assert.equal(articleText('<meta property="og:type" content="article"><body><nav>Navigation</nav><p>Actual reporting.</p></body>').trim(),'<p>Actual reporting.</p>');
  const json=JSON.stringify({'@type':'BlogPosting',articleBody:'Original published reporting.'});assert.equal(articleText(`<script type="application/ld+json">${json}</script>`),'Original published reporting.');
});
test('publisher rotation preserves small newsletter sources beside a prolific feed',()=>{
  const inventory=[...Array.from({length:80},(_,i)=>source(`https://feed.example/${i}`)),source('https://newsletter.example/a',{sourceKind:'newsletter inbox',source:'Small newsletter'})];
  const selected=selectWeeklyCandidates(inventory,null,now,5);assert.equal(selected.length,5);assert.ok(selected.some(s=>s.sourceKind==='newsletter inbox'));
});
test('inventory retains original dates and newsletter discovery when a feed finds the same source',()=>{
  const first=mergeInventory([],[source(undefined,{sourceKind:'newsletter inbox',firstCollectedAt:'2026-11-23T08:00:00Z',discoveredAt:'2026-11-23T07:00:00Z',excerpt:'private inbox text',gmailMessageId:'private'})],now);
  const merged=mergeInventory(first,[source()],now);assert.equal(merged[0].firstCollectedAt,'2026-11-23T08:00:00Z');assert.equal(merged[0].sourceKind,'newsletter inbox');assert.ok(merged[0].discoveryKinds.includes('web crawl'));assert.ok(!JSON.stringify(merged).includes('private'));
});
test('bounded inventory keeps newest newsletter discoveries when Gmail returns newest first',()=>{
  const incoming=Array.from({length:250},(_,i)=>source(`https://one.example/${i}`,{sourceKind:'newsletter inbox',publishedAt:null,discoveredAt:new Date(now.getTime()-i*60000).toISOString()}));
  const inventory=mergeInventory([],incoming,now);assert.equal(inventory.length,200);assert.equal(inventory[0].url,incoming[0].url);assert.ok(!inventory.some(s=>s.url===incoming[249].url));
});
test('stale previous-week debates cannot return using only old evidence',()=>{
  const old=source(undefined,{publishedAt:'2026-11-23T08:00:00Z',firstCollectedAt:'2026-11-23T08:00:00Z'}),previous={questions:[{signals:[old]}]},edition={questions:[{id:'21',signals:[old]}]};
  assert.throws(()=>validateCurrentEdition(edition,previous,[old],now),/no current supporting/);
  const fresh=source('https://new.example/article');edition.questions[0].signals.push(fresh);assert.equal(validateCurrentEdition(edition,previous,[old,fresh],now),edition);
});
test('recent newsletter discovery can seed an undated public article without relabeling old sources',()=>{
  const undated=source(undefined,{publishedAt:null}),edition={questions:[{id:'01',signals:[undated],uncertainty:'One publisher only.'}]};
  assert.equal(validateCurrentEdition(edition,{questions:[]},[undated],now),edition);
  assert.equal(validateCurrentEdition(edition,{questions:[{signals:[undated]}]},[undated],now),edition);
  const stale={...undated,firstCollectedAt:'2026-11-23T08:00:00Z'};
  assert.throws(()=>validateCurrentEdition({questions:[{id:'01',signals:[stale]}]},{questions:[{signals:[stale]}]},[stale],now),/no current supporting/);
});
test('new unrelated context cannot keep an unchanged old answer in the current week',()=>{
  const fresh=source(),prior={id:'21',firstSeen:'2026-11-23',answer:'The old answer.',signals:[]};
  assert.throws(()=>validateCurrentEdition({questions:[{...prior,signals:[fresh]}]},{questions:[prior]},[fresh],now),/unchanged prior-week answer/);
  const changed={...prior,answer:'A materially revised answer.',uncertainty:'One publisher only.',signals:[{...fresh,role:'Context'}]};
  assert.throws(()=>validateCurrentEdition({questions:[changed]},{questions:[prior]},[fresh],now),/no current supporting/);
});
test('source passages preserve decimal statistics instead of losing the leading digits',()=>{
  assert.equal(passages('In 2026, 93.9% of home pages had detected WCAG 2 failures. More independent testing is required.')[0].text,'In 2026, 93.9% of home pages had detected WCAG 2 failures.');
});
test('editor receives explicit evidence eligibility while old publication dates stay background',()=>{
  const fresh=source(),old=source('https://old.example/article',{publishedAt:'2026-11-23T08:00:00Z',firstCollectedAt:'2026-11-23T08:00:00Z',text:'not needed by the model'}),undated=source('https://new.example/article',{publishedAt:null});
  const evidence=editorialEvidence([fresh,old,undated],{questions:[{signals:[old]}]},now);
  assert.deepEqual(evidence.map(s=>s.currentEvidence),[true,false,true]);assert.equal(evidence[1].freshness,'Background evidence only');assert.ok(!('text' in evidence[1]));assert.equal(evidence[1].publishedAt,old.publishedAt);
});
test('old background articles cannot be selected as current citations by the generation schema',()=>{
  const fresh=source(undefined,{passages:[{id:'p0',text:'Current original public evidence.'}]}),old=source('https://old.example/article',{publishedAt:'2026-08-13T08:00:00Z',passages:[{id:'p1',text:'Older background only.'}]});
  const evidence=currentEditorialEvidence([fresh,old],{questions:[]},now),schema=weeklySchemaForSources(evidence);
  assert.deepEqual(evidence.map(s=>s.url),[fresh.url]);assert.deepEqual(schema.properties.questions.items.properties.signals.items.properties.sourceId.enum,[fresh.id]);assert.equal(old.publishedAt,'2026-08-13T08:00:00Z');
});
test('health distinguishes messages, article links, verified sources, dated freshness and current topics',()=>{
  const verified=[source(),source('https://two.example/article'),source('https://three.example/article',{sourceKind:'newsletter inbox'})];
  const health=assessCrawlHealth({verified,newsletter:{status:'ok',messages:2,articleLinks:16},edition:{questions:[{signals:[verified[0]]},{signals:[verified[2]]}]},now:new Date('2026-12-09T10:00:00Z')});
  assert.equal(health.needsAttention,false);assert.equal(health.newsletter.messages,2);assert.equal(health.newsletter.articleLinks,16);assert.equal(health.newsletter.verifiedSources,1);assert.equal(health.currentTopics,2);
  const empty=assessCrawlHealth({verified,newsletter:{status:'ok',messages:2,articleLinks:16},edition:{questions:[]},now});assert.equal(empty.needsAttention,true);assert.ok(empty.reasons.some(r=>r.includes('No current editorial questions')));
  const weak=assessCrawlHealth({verified:[],newsletter:{status:'failed'},edition:{questions:[{signals:[]}]},now:new Date('2026-12-09T10:00:00Z'),status:'failed'});assert.equal(weak.needsAttention,true);assert.ok(weak.reasons.some(s=>s.includes('midweek')));assert.ok(weak.reasons.some(s=>s.includes('Newsletter collection failed')));
});
test('weekly publication counts newsletter-discovered public evidence accurately',()=>{
  const s={...source(undefined,{sourceKind:'newsletter inbox'}),text:'An original public study reports concrete findings about interface choices.',passages:[{id:'p0',text:'An original public study reports concrete findings about interface choices.'}]};
  const review={headline:'Design **evidence**',summary:'A source-backed developing question.',questions:[{existingId:'',editorialTitle:'Design **choices**',question:'Which interface choices matter?',answer:'The answer is provisional.',why:'A concrete consequence.',uncertainty:'One source only.',category:'UX',tags:['UX'],aiLens:false,change:'New',changeReason:'A newly discovered study.',signals:[{sourceId:s.id,passageId:'p0',happened:'The study reports findings.',changes:'A bounded inference.',verdict:'Read',role:'Supports'}]}]};
  const edition=applyWeeklyReview(null,review,[s],now);assert.equal(edition.questions[0].counts.newsletters,1);assert.equal(edition.questions[0].counts.web,0);assert.equal(edition.questions[0].signals[0].kind,'Newsletter');
});

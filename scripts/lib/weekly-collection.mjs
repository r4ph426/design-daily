import {canonicalUrl,htmlToText,itemId,scoreItem} from './crawler.mjs';
import {fetchPublicText} from './public-fetch.mjs';
import {publicArticleUrl} from './newsletter.mjs';
import {articleText,passages,publisher,weekWindow} from './weekly.mjs';

export function sourceKinds(source) {
  return [...new Set([...(source.discoveryKinds||[]),source.sourceKind,source.kind==='Newsletter'?'newsletter inbox':null].filter(Boolean))];
}
export function recentSource(source,now=new Date()) {
  const date=Date.parse(source.publishedAt);
  return Number.isFinite(date)&&date<=now.getTime()+86400000&&date>=now.getTime()-7*86400000;
}
export function currentSource(source,previousUrls,now=new Date()) {
  const first=source.firstCollectedAt||source.discoveredAt;
  return recentSource(source,now)||(!source.publishedAt&&(!previousUrls.has(source.url)||first?.slice(0,10)>=weekWindow(now).start)&&Date.parse(first)>=now.getTime()-7*86400000);
}

export function editorialEvidence(sources,previous,now=new Date()) {
  const priorUrls=new Set((previous?.questions||[]).flatMap(q=>q.signals.map(s=>s.url)));
  return sources.map(({text,...source})=>({...source,currentEvidence:currentSource(source,priorUrls,now),freshness:recentSource(source,now)?'Published in the past seven days':currentSource(source,priorUrls,now)?'New undated discovery':'Background evidence only'}));
}

export function currentEditorialEvidence(sources,previous,now=new Date()) {
  return editorialEvidence(sources,previous,now).filter(source=>source.currentEvidence);
}

export function validateCurrentEdition(edition,previous,verified,now=new Date()) {
  const priorUrls=new Set((previous?.questions||[]).flatMap(q=>q.signals.map(s=>s.url)));
  const current=new Set(verified.filter(s=>currentSource(s,priorUrls,now)).map(s=>s.url));
  for(const question of edition.questions){
    const prior=previous?.questions?.find(q=>q.threadId===question.threadId||q.id===question.id);
    if(prior?.firstSeen<weekWindow(now).start&&question.answer===prior.answer){
      throw new Error(`Question ${question.id} carries an unchanged prior-week answer. Background citations cannot make an old debate this week's story. Omit it unless current relevant evidence materially changes the answer; preserve its archive identity.`);
    }
    if(!question.signals.some(s=>current.has(s.url)&&s.role!=='Context')){
      throw new Error(`Question ${question.id} has no current supporting or challenging evidence. Omit stale prior-week debates from this week's selection; do not relabel old sources as new. Their archive identities remain available.`);
    }
    const publishers=new Set(question.signals.map(s=>publisher(s.url)));
    if(publishers.size===1&&!/single (?:publisher|source)|one (?:publisher|source)|same publisher|one publication|illustrative|not independent|(?:not|cannot|doesn.t).*establish.*(?:trend|consensus)/i.test(`${question.answer} ${question.uncertainty}`)){
      throw new Error(`Question ${question.id} has only one source publisher. Explicitly identify that evidence limit in uncertainty; frame examples as illustrative, not as evidence of an industry-wide trend.`);
    }
  }
  return edition;
}

export function selectWeeklyCandidates(inventory,previous,now=new Date(),limit=120) {
  const previousUrls=new Set((previous?.questions||[]).flatMap(q=>q.signals.map(s=>s.url)));
  const score=s=>scoreItem({...s,publishedAt:s.publishedAt||s.discoveredAt||s.firstCollectedAt,excerpt:''},now);
  const ranked=[...inventory].sort((a,b)=>Number(currentSource(b,previousUrls,now))-Number(currentSource(a,previousUrls,now))||score(b)-score(a));
  // Round-robin publishers/newsletters: a prolific feed cannot crowd out the inbox.
  const groups=new Map();
  for(const item of ranked){const key=sourceKinds(item).includes('newsletter inbox')?`newsletter:${item.source}`:publisher(item.url);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(item);}
  const result=[];
  for(let round=0;result.length<limit;round++){
    let added=0;
    for(const entries of groups.values())if(entries[round]&&result.length<limit){result.push(entries[round]);added++;}
    if(!added)break;
  }
  return result;
}

export async function inspectWeeklyCandidates(selected,{request=fetchPublicText,now=new Date()}={}) {
  const sources=[],rejections=[];
  for(let offset=0;offset<selected.length;offset+=6){
    await Promise.all(selected.slice(offset,offset+6).map(async item=>{
      try{
        let fetched=await request(item.url,{timeout:12000,limit:1500000,maxRedirects:6});
        const url=publicArticleUrl(fetched.url);
        if(!url){rejections.push({reason:'not-public-article'});return;}
        // A personalized redirect response is not proof that its clean URL is public.
        if(url!==canonicalUrl(fetched.url)){
          fetched=await request(url,{timeout:12000,limit:1500000,maxRedirects:6});
          if(publicArticleUrl(fetched.url)!==url||canonicalUrl(fetched.url)!==url){rejections.push({reason:'personalized-destination'});return;}
        }
        const text=htmlToText(articleText(fetched.text)).slice(0,20000);
        if(text.length<500||/enable javascript and cookies to continue|just a moment\.\.\.|access denied/i.test(text.slice(0,700))){rejections.push({reason:'article-text-unavailable'});return;}
        const meta=[...fetched.text.matchAll(/<meta\b[^>]*>/gi)].find(m=>/(?:property|name)=["'](?:article:published_time|datePublished|date)["']/i.test(m[0]))?.[0];
        const date=meta?.match(/\bcontent=["']([^"']+)["']/i)?.[1];
        // Newsletter receipt is discovery time, never an article publication date.
        const publishedAt=Number.isFinite(Date.parse(date))?new Date(date).toISOString():item.dateKnown===false?null:item.publishedAt||null;
        const evidence=passages(text).slice(0,24);if(evidence.length<2){rejections.push({reason:'insufficient-passages'});return;}
        sources.push({...item,publishedAt,id:itemId({url}),url,source:publisher(url),discoveryKinds:sourceKinds(item),firstCollectedAt:item.firstCollectedAt||item.discoveredAt||now.toISOString(),title:htmlToText(fetched.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]||item.title).slice(0,240),text,passages:evidence});
      }catch{rejections.push({reason:'fetch-unavailable'});}
    }));
  }
  const merged=new Map();
  for(const source of sources){const old=merged.get(source.url);merged.set(source.url,old?{...old,discoveryKinds:[...new Set([...sourceKinds(old),...sourceKinds(source)])],firstCollectedAt:[old.firstCollectedAt,source.firstCollectedAt].sort()[0]}:source);}
  return {verified:[...merged.values()].sort((a,b)=>a.url.localeCompare(b.url)),rejections};
}

export function assessCrawlHealth({edition,previous,verified=[],newsletter={},candidates=0,rejections=[],now=new Date(),status='ok'}) {
  const window=weekWindow(now),previousUrls=new Set((previous?.questions||[]).flatMap(q=>q.signals.map(s=>s.url)));
  const current=verified.filter(s=>currentSource(s,previousUrls,now));
  const currentUrls=new Set(current.map(s=>s.url));
  const questions=edition?.questions||[];
  const currentTopics=questions.filter(q=>q.signals.some(s=>currentUrls.has(s.url))).length;
  const reasons=[];
  const publishers=new Set(current.map(s=>publisher(s.url))).size;
  if(newsletter.status!=='ok')reasons.push('Newsletter collection failed.');
  else if(!newsletter.messages)reasons.push('No newsletter messages found in the configured lookback.');
  else if(!verified.some(s=>sourceKinds(s).includes('newsletter inbox')))reasons.push('Newsletter messages arrived but no article destinations could be verified.');
  if(publishers<3)reasons.push(`Only ${publishers} independent publishers have current verifiable candidates (minimum 3).`);
  if(!currentTopics)reasons.push(questions.length?'The edition contains only older questions without current evidence.':'No current editorial questions have been selected.');
  if(window.weekday>=3&&currentTopics<2)reasons.push(`Only ${currentTopics} current topics by midweek (minimum 2).`);
  if(status!=='ok')reasons.push('The crawl did not finish successfully.');
  return {schemaVersion:1,weekStart:window.start,collectedAt:now.toISOString(),status,needsAttention:reasons.length>0,reasons,newsletter:{status:newsletter.status||'failed',messages:newsletter.messages||0,articleLinks:newsletter.articleLinks||0,verifiedSources:verified.filter(s=>sourceKinds(s).includes('newsletter inbox')).length},candidates,verifiedSources:verified.length,knownFreshSources:verified.filter(s=>recentSource(s,now)).length,newUndatedSources:current.filter(s=>!s.publishedAt).length,currentPublishers:publishers,currentTopics,questions:questions.length,rejections:rejections.reduce((o,r)=>(o[r.reason]=(o[r.reason]||0)+1,o),{})};
}

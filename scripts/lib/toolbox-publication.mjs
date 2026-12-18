import {renderToolboxEmail} from './toolbox-email.mjs';
import {recentToolboxFindings, toolboxFindingWindow} from '../../shared/toolbox-findings.mjs';
import {createHash} from 'node:crypto';
import {canonicalToolUrl,validateToolboxData} from './toolbox.mjs';

const editable=['description','recommendation','access','setup'];
// Passage text comes from fetched source data, never from generated quotations.
export function sourcePassages(text,sourceId){
  const passages=[];
  for(let start=0;start<text.length;){
    let end=Math.min(start+350,text.length);
    // Prefer a nearby word break without creating many undersized passages.
    if(end<text.length){const space=text.lastIndexOf(' ',end);if(space>=end-65)end=space;}
    const passage=text.slice(start,end).trim();
    if(passage.length>=20)passages.push({id:`${sourceId}.p${passages.length}`,text:passage});
    start=end;
  }
  return passages;
}
// IDs are unique within the current review, even when two sources have a first passage.
export function toolboxEvidenceIndex(sources){
  const index=new Map();
  for(const source of sources)for(const passage of source.passages){
    if(index.has(passage.id))throw new Error('Duplicate Toolbox evidence ID.');
    index.set(passage.id,{source,passage});
  }
  return index;
}

export function resolveToolboxEvidence(review,sources){
  if(!Array.isArray(review?.proposals)||review.proposals.length>10)throw new Error('Invalid Toolbox review batch.');
  const index=toolboxEvidenceIndex(sources);
  return {proposals:review.proposals.map(proposal=>{
    const match=index.get(proposal?.evidenceId);
    if(!match)throw new Error('Toolbox review selected an unknown evidence ID.');
    const {source,passage}=match;
    if(typeof passage.text!=='string'||passage.text.length<20||passage.text.length>350||!source.text.includes(passage.text)){
      throw new Error('Toolbox evidence does not match the fetched source text.');
    }
    return {...proposal,sourceId:source.id,evidence:passage.text};
  })};
}

export function applyToolboxReview(before,review,sources,now=new Date()) {
  validateToolboxData(before);
  if(!Array.isArray(review.proposals)||review.proposals.length>10)throw new Error('Invalid Toolbox review batch.');
  const after=structuredClone(before),changes=[],warnings=[],seen=new Set();
  const sourceMap=new Map(sources.map(s=>[s.id,s]));
  const reviewed=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',day:'numeric',month:'short',year:'numeric'}).format(now);
  for(const proposal of review.proposals){
    const source=sourceMap.get(proposal.sourceId);
    if(!source||typeof proposal.evidence!=='string'||proposal.evidence.length<20||proposal.evidence.length>400||!source.text.includes(proposal.evidence))throw new Error('Review lacks a verified source passage.');
    const key=canonicalToolUrl(source.url);
    if(seen.has(key))throw new Error('Repeated source in review.');seen.add(key);
    const existing=after.tools.find(t=>canonicalToolUrl(t.url)===key);
    const fields={};
    for(const field of editable){
      const value=proposal[field];
      if(typeof value!=='string'||!value.trim()||value.length>800||/[\u0000-\u001f]/.test(value))throw new Error('Invalid review text.');
      fields[field]=value.trim();
    }
    if(existing){
      // Preserve editorial recommendations during automatic source reviews.
      fields.recommendation = existing.recommendation;
      const diff=editable.filter(field=>existing[field]!==fields[field]).map(field=>({field,before:existing[field],after:fields[field]}));
      if(!diff.length)continue;
      Object.assign(existing,fields,{reviewed});
      changes.push({kind:'changed',id:existing.id,title:existing.title,url:existing.url,fields:diff,evidence:proposal.evidence});
    }else{
      if(changes.filter(c=>c.kind==='new').length>=3)throw new Error('Too many new Toolbox entries.');
      if(typeof proposal.title!=='string'||!proposal.title.trim()||proposal.title.length>100)throw new Error('Invalid tool name.');
      const tool={id:`auto-${createHash('sha256').update(key).digest('hex').slice(0,12)}`,title:proposal.title.trim(),type:proposal.type,categories:proposal.categories,practices:proposal.practices,...fields,verdict:'Watching',confidence:'Medium',reviewed,source:new URL(source.url).hostname,url:source.url};
      tool.recommendation=`Source-reviewed; not yet team-tested. ${tool.recommendation}`;
      after.tools.push(tool);changes.push({kind:'new',id:tool.id,title:tool.title,url:tool.url,entry:tool,evidence:proposal.evidence});
    }
  }
  validateToolboxData(after);
  if(changes.length){
    const {end, label} = toolboxFindingWindow(now);
    after.findings = structuredClone(before.findings || before.weeklySignals);
    // Rewording or re-reviewing an existing tool never creates a new finding.
    for (const change of changes.filter(change => change.kind === 'new')) {
      const tool = after.tools.find(tool => tool.id === change.id);
      after.findings.push({title:tool.title,verdict:tool.verdict,summary:tool.recommendation,source:tool.source,url:tool.url,foundOn:end});
    }
    after.weekLabel = `Last 7 days · ${label}`;
    after.weeklySignals = recentToolboxFindings(after, now);
  }
  return {after,changes,warnings};
}

export function toolboxEmail(log,{status='published',commit='',runUrl=''}={}){
  const heading=status==='failed'?'Toolbox refresh failed':status==='unchanged'?'Toolbox: no published changes':'Toolbox update';
  const lines=[`${heading} · ${log.date}`,'',status==='published'?'The changes below were published automatically.':status==='unchanged'?'The review found no material changes to publish.':'Publication or delivery needs attention.','',...log.changes.flatMap(c=>[`${c.kind==='new'?'NEW':'CHANGED'}: ${c.title}`,c.url,...(c.fields||[]).flatMap(f=>[`${f.field}:`,`Before: ${f.before}`,`After: ${f.after}`]),...(c.entry?[`Verdict: ${c.entry.verdict}`,c.entry.recommendation]:[]),`Source passage: ${c.evidence}`,'']),...(log.warnings||[]).map(w=>`CHECK: ${w}`),'New entries are source-reviewed, not team-tested. Existing editorial verdicts were preserved.','',`Live Toolbox: https://r4ph426.github.io/design-daily/#/toolbox`,...(commit?[`Commit: https://github.com/r4ph426/design-daily/commit/${commit}`]:[]),...(runUrl?[`Run: ${runUrl}`]:[]),'Reply with the tool name and correction, or revert the linked commit.'];
  return {subject:`design / daily · ${heading} · ${log.date}`,text:lines.join('\n'),html:renderToolboxEmail(log,{status,commit,runUrl})};
}

export async function sendToolboxEmail(message,env=process.env,request=fetch,onSending=async()=>{}){
  const {BREVO_API_KEY,TOOLBOX_EMAIL_FROM,TOOLBOX_EMAIL_TO}=env;
  if(!BREVO_API_KEY||!TOOLBOX_EMAIL_FROM||!TOOLBOX_EMAIL_TO)throw new Error('Configure BREVO_API_KEY, TOOLBOX_EMAIL_FROM and TOOLBOX_EMAIL_TO repository secrets to deliver the Toolbox log.');
  const address=/^[^\s<>@,]+@[^\s<>@,]+\.[^\s<>@,]+$/;
  const to=[...new Set(TOOLBOX_EMAIL_TO.split(',').map(s=>s.trim()).filter(Boolean))];
  if(!address.test(TOOLBOX_EMAIL_FROM)||!to.length||to.length>10||to.some(s=>!address.test(s))||/\s/.test(BREVO_API_KEY))throw new Error('Invalid Toolbox email configuration.');
  const key=createHash('sha256').update(JSON.stringify({from:TOOLBOX_EMAIL_FROM,to,...message})).digest('hex');
  await onSending(); // Persist before the first POST; a failed checkpoint prevents sending.
  let response;
  try{
    response=await request('https://api.brevo.com/v3/smtp/email',{method:'POST',redirect:'error',headers:{'api-key':BREVO_API_KEY,'content-type':'application/json',accept:'application/json'},body:JSON.stringify({sender:{email:TOOLBOX_EMAIL_FROM,name:'design / daily'},replyTo:{email:TOOLBOX_EMAIL_FROM},to:to.map(email=>({email})),subject:message.subject,...(message.html?{htmlContent:message.html}:{textContent:message.text}),tags:[message.kind==='weekly'?'design-daily-weekly':message.kind==='health'?'design-daily-health':'design-daily-toolbox'],headers:{'Idempotency-Key':`toolbox-${key}`}}),signal:AbortSignal.timeout(20000)});
  }catch{throw Object.assign(new Error('Brevo acceptance is uncertain. Check transactional logs before retrying.'),{ambiguous:true});}
  if(response.status!==201){
    const rejected=[400,401,402,403,404,405,413,415,422,429].includes(response.status);
    throw Object.assign(new Error(rejected?`Brevo rejected the Toolbox email (HTTP ${response.status}). Check sender verification, API key and account quota.`:`Brevo acceptance is uncertain (HTTP ${response.status}). Check transactional logs before retrying.`),{ambiguous:!rejected});
  }
  let result;
  try{result=await response.json();}catch{}
  if(typeof result?.messageId!=='string'||!/^<?[A-Za-z0-9_.+\-]{1,160}@[A-Za-z0-9.-]{1,90}>?$/.test(result.messageId))throw Object.assign(new Error('Brevo acceptance is uncertain (invalid acknowledgement). Check transactional logs before retrying.'),{ambiguous:true});
  return true;
}

export async function deliverToolboxDaily(message,{day,deliveryKind='daily',state={},persist,env=process.env,request=fetch}){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day)||typeof persist!=='function')throw new Error('A dated durable delivery store is required.');
  if(!['daily','published','unchanged','failed'].includes(deliveryKind))throw new Error('Invalid Toolbox delivery kind.');
  if(!state||Array.isArray(state)||typeof state!=='object'||Object.entries(state).some(([key,record])=>!/^\d{4}-\d{2}-\d{2}(?::(?:published|unchanged|failed))?$/.test(key)||!record||!['sending','uncertain','rejected','accepted'].includes(record.status)))throw new Error('Invalid Toolbox delivery state. Inspect it before retrying.');
  const key=deliveryKind==='daily'?day:`${day}:${deliveryKind}`;
  const previous=state[key];
  if(previous?.status==='accepted')return 'already-accepted';
  if(['sending','uncertain'].includes(previous?.status))throw new Error('Prior Toolbox delivery is uncertain. Check Brevo transactional logs and reconcile the delivery state before retrying.');
  let checkpointed=false;
  try{
    await sendToolboxEmail(message,env,request,async()=>{
      await persist({...state,[key]:{status:'sending'}});
      checkpointed=true;
    });
  }catch(error){
    if(checkpointed)await persist({...state,[key]:{status:error.ambiguous?'uncertain':'rejected'}});
    throw error;
  }
  await persist({...state,[key]:{status:'accepted'}});
  return 'accepted';
}

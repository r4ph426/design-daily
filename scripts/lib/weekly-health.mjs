import {createHash} from 'node:crypto';
import {weekWindow} from './weekly.mjs';
import {TOOLBOX_EMAIL_COLORS as colors} from './toolbox-email.mjs';
import {sendToolboxEmail} from './toolbox-publication.mjs';

const count=value=>Number.isSafeInteger(value)&&value>=0?value:null;
const date=value=>Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const clean=value=>String(value||'').replace(/[\u0000-\u001f]/g,' ').slice(0,400);
const esc=value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');

export function assessWeeklyHealth({health,edition,run,now=new Date()}={}) {
  const week=weekWindow(now),reasons=[];
  const metrics={newsletterMessages:count(health?.newsletter?.messages),newsletterLinks:count(health?.newsletter?.articleLinks),newsletterSources:count(health?.newsletter?.verifiedSources),verifiedSources:count(health?.verifiedSources),currentPublishers:count(health?.currentPublishers),currentTopics:count(health?.currentTopics)};
  const result={weekStart:week.start,date:week.date,checkedAt:now.toISOString(),status:'healthy',reasons,metrics,runId:run?.id||null,runUrl:run?.url||'',collectedAt:date(health?.collectedAt)};
  if([0,6].includes(week.weekday))return {...result,status:'weekend'};
  const add=(code,detail,next)=>reasons.push({code,detail:clean(detail),next});
  const running=run&&['queued','pending','waiting','in_progress','requested'].includes(run.status);
  if(running){
    const age=now.getTime()-Date.parse(run.startedAt||run.createdAt);
    if(Number.isFinite(age)&&age<30*60000)return {...result,status:'pending'};
    add('CRAWL_STUCK','The latest production crawl has not completed within 30 minutes.','Inspect the linked crawl before restarting it.');
  }
  if(run?.status==='completed'&&run.conclusion!=='success')add('CRAWL_FAILED',`The latest production crawl finished with ${run.conclusion||'an unknown result'}${run.failedStep?` at ${run.failedStep}`:''}.`,'Inspect the failed workflow step. The previous edition may still be live.');
  if(!run)add('CRAWL_MISSING','No production crawl run could be found.','Check that the weekday publication workflow is enabled.');
  if(!health||health.schemaVersion!==1||!date(health.collectedAt)){
    add('DIAGNOSTICS_MISSING','No valid collection diagnostics are available.','Inspect the crawl and its weekly-crawl-health artifact.');
  }else{
    if(health.status!=='ok')add('COLLECTION_FAILED','The latest source collection or editorial review did not finish successfully.','Inspect the crawl diagnostics; do not fill the edition with old questions.');
    if(health.newsletter?.status!=='ok')add('INBOX_FAILED','Newsletter inbox collection failed.','Check the existing read-only Gmail authorization and the crawl step.');
    else if(metrics.newsletterMessages===0)add('INBOX_EMPTY','No newsletter messages were found in the configured lookback.','Check the inbox query and subscription delivery.');
    else if(metrics.newsletterSources===0)add('NEWSLETTER_SOURCES_MISSING','Newsletter messages arrived, but no public article destinations were verified.','Inspect extraction and redirect failures in the crawl diagnostics.');
    if(metrics.currentPublishers===null)add('COVERAGE_UNKNOWN','Independent current-source coverage could not be determined.','Inspect the crawl health diagnostics.');
    else if(metrics.currentPublishers<3)add('FEW_PUBLISHERS',`Only ${metrics.currentPublishers} independent publishers have current verifiable candidates; the minimum is 3.`,'Review failed feeds and newsletter article destinations before adding sources.');
    if(metrics.currentTopics===0)add('NO_CURRENT_TOPICS','No current editorial topics were selected.','Review the verified sources and the editorial validation failure.');
    else if(week.weekday>=3&&(metrics.currentTopics===null||metrics.currentTopics<2))add('FEW_MIDWEEK_TOPICS',`Only ${metrics.currentTopics??'an unknown number of'} current topics are available by midweek; the minimum is 2.`,'Review the current source mix and any omitted substantive topics.');
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',hour:'2-digit',hourCycle:'h23'}).format(now));
    if(hour>=10&&weekWindow(new Date(health.collectedAt)).date!==week.date)add('TODAYS_CRAWL_MISSING',`No completed collection is recorded for ${week.date}.`,'Check whether today\'s scheduled crawl was delayed, disabled or failed.');
    if(health.needsAttention&&!reasons.length)add('CRAWL_HEALTH_WARNING',(health.reasons||[]).map(clean).join(' ')||'The crawler reported a collection warning.','Inspect the linked diagnostics and source checks.');
  }
  if(edition?.cadence!=='weekly'||edition.weekStart!==week.start)add('CURRENT_EDITION_MISSING','The current calendar week has no published weekly edition.','Inspect the latest production crawl and deployment.');
  else if(edition.questions?.length&&edition.questions.every(q=>q.firstSeen<week.start&&!(q.history||[]).some(h=>date(h.at)?.slice(0,10)>=week.start&&['Answer revised','Correction'].includes(h.kind))))add('STALE_QUESTIONS','The edition contains only older questions without a material answer update this week.','Review fresh newsletter and web evidence instead of carrying the same debate forward.');
  return {...result,status:reasons.length?'attention':'healthy'};
}

export function parseAlertState(value) {
  if(!value)return {schemaVersion:1,activeIncident:null,deliveries:{}};
  if(value.schemaVersion!==1||!value.deliveries||Array.isArray(value.deliveries)||typeof value.deliveries!=='object')throw new Error('Invalid weekly alert state; inspect the state branch before sending.');
  const deliveries={};
  for(const [id,d] of Object.entries(value.deliveries)){
    if(!/^\d+-\d+$/.test(id)||!['sending','uncertain','rejected','accepted'].includes(d?.status)||!date(d.at))throw new Error('Invalid weekly alert delivery record.');
    deliveries[id]={status:d.status,at:d.at};
  }
  const incident=value.activeIncident;
  if(incident&&(!/^\d+-\d+$/.test(incident.id)||!/^[a-f0-9]{64}$/.test(incident.fingerprint)||!date(incident.firstDetectedAt)))throw new Error('Invalid weekly alert incident.');
  return {schemaVersion:1,activeIncident:incident?{id:incident.id,fingerprint:incident.fingerprint,firstDetectedAt:incident.firstDetectedAt}:null,deliveries};
}

export function planWeeklyAlert(assessment,rawState,{runId,runAttempt=1}={}) {
  const state=parseAlertState(rawState);
  if(['pending','weekend'].includes(assessment.status))return {action:'skip',state};
  if(assessment.status==='healthy')return {action:state.activeIncident?'recover':'skip',state:{...state,activeIncident:null}};
  if(!/^\d+$/.test(String(runId))||!/^\d+$/.test(String(runAttempt)))throw new Error('A GitHub run identity is required for a weekly alert.');
  const fingerprint=createHash('sha256').update(JSON.stringify([assessment.weekStart,assessment.reasons.map(r=>r.code).sort()])).digest('hex');
  const activeIncident=state.activeIncident?.fingerprint===fingerprint?state.activeIncident:{id:`${runId}-${runAttempt}`,fingerprint,firstDetectedAt:assessment.checkedAt};
  const next={...state,activeIncident},previous=state.deliveries[activeIncident.id];
  return {action:previous?.status==='accepted'?'skip':['sending','uncertain'].includes(previous?.status)?'blocked':'send',state:next};
}

export function weeklyHealthEmail(assessment) {
  const subject=`design / daily · Early warning · ${assessment.date}`;
  const labels={newsletterMessages:'Newsletter messages',newsletterLinks:'Discovered article links',newsletterSources:'Verified newsletter sources',verifiedSources:'Verified articles',currentPublishers:'Current source publishers',currentTopics:'Current topics'};
  const metrics=Object.entries(labels).map(([key,label])=>`${label}: ${assessment.metrics[key]??'Unavailable'}`);
  const reasons=assessment.reasons.flatMap(r=>[r.detail,`Next step: ${r.next}`]);
  const text=[subject,`Week of ${assessment.weekStart}`,'',...reasons,'',...metrics,'',`Checked: ${assessment.checkedAt}`,assessment.collectedAt?`Collection: ${assessment.collectedAt}`:'Collection time unavailable',assessment.runUrl?`Workflow: ${assessment.runUrl}`:'No production run found.','Read: https://r4ph426.github.io/design-daily/'].join('\n');
  const ui="'Inter',sans-serif",ed="'Neue Reckless',serif",c=colors;
  const p=value=>`<p style="font-family:${ui};font-size:15px;line-height:1.6;margin:0 0 14px;">${esc(value)}</p>`;
  const rows=assessment.reasons.map((r,i)=>`<tr><td style="padding:20px 24px;border-top:1px solid ${c.paper};"><p style="font-family:${ed};font-size:30px;font-style:italic;color:${c.coral};margin:0 0 10px;">${String(i+1).padStart(2,'0')}</p>${p(r.detail)}${p(r.next)}</td></tr>`).join('');
  const runLink=/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/.test(assessment.runUrl)?`<a href="${esc(assessment.runUrl)}" style="font-family:${ui};color:${c.ink};text-decoration:underline;">Inspect the crawl ↗</a>`:'';
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head><body style="margin:0;background:${c.paper};color:${c.ink};"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:24px 12px;"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:680px;background:${c.white};border-collapse:collapse;"><tr><td style="padding:24px;"><p style="font-family:${ui};font-size:20px;color:${c.coral};margin:0;">design / daily</p><p style="font-family:${ui};font-size:11px;margin:4px 0 24px;">by ra.re design</p><h1 style="font-family:${ed};font-size:38px;font-weight:400;line-height:1.2;margin:0 0 16px;">This week needs attention.</h1>${p(`Week of ${assessment.weekStart} · Checked ${assessment.date}`)}${p('The source collection or editorial coverage needs a review. No filler should be added to hide the gap.')}</td></tr>${rows}<tr><td style="padding:24px;border-top:1px solid ${c.paper};">${metrics.map(p).join('')}${p(`Last collection: ${assessment.collectedAt||'Unavailable'}`)}${runLink}</td></tr></table></td></tr></table></body></html>`;
  return {kind:'health',subject,text,html};
}

export async function deliverWeeklyAlert(plan,assessment,{persist,env=process.env,request=fetch}={}) {
  if(plan.action==='blocked')throw new Error('Prior weekly alert acceptance is uncertain. Reconcile the state branch against Brevo logs before retrying.');
  if(plan.action==='recover'){await persist(plan.state);return 'recovered';}
  if(plan.action!=='send')return 'skipped';
  let state=parseAlertState(plan.state),checkpointed=false;
  const id=state.activeIncident.id;
  const checkpoint=async status=>{state={...state,deliveries:{...state.deliveries,[id]:{status,at:assessment.checkedAt}}};await persist(state);};
  try{
    await sendToolboxEmail(weeklyHealthEmail(assessment),env,request,async()=>{await checkpoint('sending');checkpointed=true;});
  }catch(error){if(checkpointed)await checkpoint(error.ambiguous?'uncertain':'rejected');throw error;}
  await checkpoint('accepted');
  return 'accepted';
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {assessWeeklyHealth,planWeeklyAlert,parseAlertState,deliverWeeklyAlert,weeklyHealthEmail} from '../scripts/lib/weekly-health.mjs';
import {createAlertStateStore} from '../scripts/lib/weekly-health-store.mjs';

const now=new Date('2026-12-08T10:00:00Z');
const health={schemaVersion:1,weekStart:'2026-12-07',collectedAt:'2026-12-08T08:00:00Z',status:'ok',needsAttention:false,newsletter:{status:'ok',messages:12,articleLinks:355,verifiedSources:27},verifiedSources:42,currentPublishers:15,currentTopics:4};
const edition={cadence:'weekly',weekStart:'2026-12-07',questions:[{firstSeen:'2026-12-08',history:[]}]};
const run={id:123,status:'completed',conclusion:'success',createdAt:'2026-12-08T07:59:00Z',url:'https://github.com/r4ph426/design-daily/actions/runs/123'};
const assessment=(changes={})=>assessWeeklyHealth({health,edition,run,now,...changes});
const env={BREVO_API_KEY:'fixture-key',TOOLBOX_EMAIL_FROM:'sender@example.com',TOOLBOX_EMAIL_TO:'owner@example.com'};
const accepted=async()=>({status:201,json:async()=>({messageId:'health@brevo.test'})});
const weak=()=>assessment({health:{...health,currentPublishers:1}});

test('healthy weekday coverage sends no early warning',()=>{
  const a=assessment();assert.equal(a.status,'healthy');assert.equal(a.metrics.newsletterMessages,12);assert.equal(a.metrics.newsletterSources,27);
  assert.equal(planWeeklyAlert(a,null,{runId:1}).action,'skip');
});
test('insufficient publishers, missing inbox and no current topics are actionable',()=>{
  const a=assessment({health:{...health,currentPublishers:1,currentTopics:0,newsletter:{status:'failed'}}});
  assert.equal(a.status,'attention');assert.deepEqual(a.reasons.map(r=>r.code),['INBOX_FAILED','FEW_PUBLISHERS','NO_CURRENT_TOPICS']);
  assert.equal(a.metrics.newsletterMessages,null);
});
test('two current topics are required from Wednesday, without padding Tuesday',()=>{
  const one={...health,currentTopics:1};assert.equal(assessment({health:one}).status,'healthy');
  const wed=assessment({health:{...one,collectedAt:'2026-12-09T08:00:00Z'},now:new Date('2026-12-09T10:00:00Z')});
  assert.ok(wed.reasons.some(r=>r.code==='FEW_MIDWEEK_TOPICS'));
});
test('missed crawls are detected at the Berlin deadline, including summer time',()=>{
  const old={...health,collectedAt:'2026-12-07T08:00:00Z'};
  assert.ok(assessment({health:old}).reasons.some(r=>r.code==='TODAYS_CRAWL_MISSING'));
  assert.ok(!assessment({health:old,now:new Date('2026-12-08T08:30:00Z')}).reasons.some(r=>r.code==='TODAYS_CRAWL_MISSING'));
  const summer=assessment({health:{...health,collectedAt:'2026-07-06T08:00:00Z'},now:new Date('2026-07-07T08:00:00Z')});
  assert.ok(summer.reasons.some(r=>r.code==='TODAYS_CRAWL_MISSING'));
});
test('failed production runs alert even if the previous source collection looked healthy',()=>{
  const a=assessment({run:{...run,conclusion:'failure',failedStep:'Deploy to GitHub Pages'}});
  assert.equal(a.status,'attention');assert.match(a.reasons[0].detail,/Deploy to GitHub Pages/);
});
test('short running crawls defer decisions without clearing an existing incident',()=>{
  const a=assessment({run:{...run,status:'in_progress',startedAt:'2026-12-08T09:50:00Z'}});
  assert.equal(a.status,'pending');
  const previous=planWeeklyAlert(weak(),null,{runId:1}).state;
  assert.deepEqual(planWeeklyAlert(a,previous,{runId:2}).state,previous);
  const stuck=assessment({run:{...run,status:'in_progress',startedAt:'2026-12-08T08:00:00Z'}});assert.ok(stuck.reasons.some(r=>r.code==='CRAWL_STUCK'));
});
test('weekends are quiet and older unchanged questions remain detectable',()=>{
  assert.equal(assessment({now:new Date('2026-12-12T10:00:00Z')}).status,'weekend');
  const old=assessment({edition:{...edition,questions:[{firstSeen:'2026-11-23',history:[{kind:'Evidence added',at:'2026-12-08T08:00:00Z'}]}]}});
  assert.ok(old.reasons.some(r=>r.code==='STALE_QUESTIONS'));
  const revised=assessment({edition:{...edition,questions:[{firstSeen:'2026-11-23',history:[{kind:'Answer revised',at:'2026-12-08T08:00:00Z'}]}]}});
  assert.equal(revised.status,'healthy');
});
test('accepted incidents are suppressed across repeated checks and later days',()=>{
  const a=weak(),first=planWeeklyAlert(a,null,{runId:1});
  const state={...first.state,deliveries:{'1-1':{status:'accepted',at:now.toISOString()}}};
  const again=planWeeklyAlert({...a,checkedAt:'2026-12-09T10:00:00Z'},state,{runId:2});
  assert.equal(again.action,'skip');assert.equal(again.state.activeIncident.id,'1-1');
});
test('recovery and materially different incidents permit a new alert',()=>{
  const first=planWeeklyAlert(weak(),null,{runId:1}),state={...first.state,deliveries:{'1-1':{status:'accepted',at:now.toISOString()}}};
  const recovered=planWeeklyAlert(assessment(),state,{runId:2});assert.equal(recovered.action,'recover');assert.equal(recovered.state.activeIncident,null);
  assert.equal(planWeeklyAlert(weak(),recovered.state,{runId:3}).action,'send');
  const changed=assessment({health:{...health,currentTopics:0}});assert.equal(planWeeklyAlert(changed,state,{runId:4}).action,'send');
});
test('uncertain or in-flight delivery cannot automatically send again',async()=>{
  for(const status of ['sending','uncertain']){
    const first=planWeeklyAlert(weak(),null,{runId:1});first.state.deliveries['1-1']={status,at:now.toISOString()};
    const plan=planWeeklyAlert(weak(),first.state,{runId:2});assert.equal(plan.action,'blocked');
    await assert.rejects(()=>deliverWeeklyAlert(plan,weak(),{persist:async()=>{},env,request:accepted}),/uncertain/);
  }
});
test('durable reservation precedes the email API and acknowledgement follows it',async()=>{
  const events=[],a=weak(),plan=planWeeklyAlert(a,null,{runId:1});
  const result=await deliverWeeklyAlert(plan,a,{env,persist:async state=>events.push(state.deliveries['1-1'].status),request:async(url,init)=>{
    events.push('api');assert.equal(url,'https://api.brevo.com/v3/smtp/email');const body=JSON.parse(init.body);assert.deepEqual(body.tags,['design-daily-health']);assert.ok(!init.body.includes(env.BREVO_API_KEY));return accepted();
  }});
  assert.equal(result,'accepted');assert.deepEqual(events,['sending','api','accepted']);
});
test('failed checkpoints prevent sending and ambiguous sends persist uncertainty',async()=>{
  const a=weak(),plan=planWeeklyAlert(a,null,{runId:1});let calls=0;
  await assert.rejects(()=>deliverWeeklyAlert(plan,a,{env,persist:async()=>{throw new Error('checkpoint unavailable');},request:async()=>{calls++;return accepted();}}),/checkpoint unavailable/);assert.equal(calls,0);
  const statuses=[];await assert.rejects(()=>deliverWeeklyAlert(plan,a,{env,persist:async s=>statuses.push(s.deliveries['1-1'].status),request:async()=>{throw new Error('provider secret response');}}),/uncertain/);assert.deepEqual(statuses,['sending','uncertain']);
});
test('health emails include useful counts and next steps, escape source text and omit unsafe links',()=>{
  const a=weak();a.reasons[0].detail='<script>bad</script>';a.runUrl='javascript:alert(1)';
  const m=weeklyHealthEmail(a);assert.ok(m.text.includes('Newsletter messages: 12'));assert.ok(m.text.includes('Verified newsletter sources: 27'));assert.ok(m.text.includes('Next step:'));
  assert.ok(m.html.includes('&lt;script&gt;'));assert.ok(!m.html.includes('<script>'));assert.ok(!m.html.includes('href="javascript:'));assert.ok(m.html.includes('role="presentation"'));
  assert.ok(!m.html.includes('owner@example.com'));
});
test('malformed state is rejected instead of silently resending an alert',()=>{
  assert.throws(()=>parseAlertState({schemaVersion:1,deliveries:{bad:{status:'accepted',at:now.toISOString()}}}),/Invalid/);
});
test('delivery checkpoints use a separate orphan branch and leave main untouched',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'weekly-health-state-')),remote=path.join(dir,'remote.git'),work=path.join(dir,'work');
  const git=(args,cwd=work)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
  try{
    git(['init','--bare',remote],dir);git(['init','-b','main',work],dir);await writeFile(path.join(work,'main.txt'),'main stays unchanged\n');git(['add','main.txt']);git(['-c','user.name=Fixture','-c','user.email=fixture@example.com','commit','-m','Initial']);git(['remote','add','origin',remote]);git(['push','origin','main']);
    const head=git(['rev-parse','HEAD']),state=planWeeklyAlert(weak(),null,{runId:1}).state;
    state.deliveries['1-1']={status:'sending',at:now.toISOString()};
    const persist=createAlertStateStore(null,{directory:work});await persist(state);
    const first=git(['rev-parse','refs/heads/codex/weekly-health-state'],remote);
    assert.equal(git(['rev-list','--parents','-n','1',first],remote),first);
    assert.deepEqual(git(['ls-tree','--name-only',first],remote),'state.json');
    state.deliveries['1-1'].status='accepted';await persist(state);
    const saved=JSON.parse(git(['show','refs/heads/codex/weekly-health-state:state.json'],remote));assert.equal(saved.deliveries['1-1'].status,'accepted');
    assert.equal(git(['rev-parse','HEAD']),head);assert.equal(await readFile(path.join(work,'main.txt'),'utf8'),'main stays unchanged\n');assert.equal(git(['status','--porcelain']),'');
    await assert.rejects(()=>createAlertStateStore(first,{directory:work})(state),/checkpoint could not be saved/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

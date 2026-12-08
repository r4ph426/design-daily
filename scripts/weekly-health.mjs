import {readFile,mkdir,writeFile,appendFile} from 'node:fs/promises';
import {createAlertStateStore} from './lib/weekly-health-store.mjs';
import {assessWeeklyHealth,parseAlertState,planWeeklyAlert,deliverWeeklyAlert,weeklyHealthEmail} from './lib/weekly-health.mjs';
import {checkWeeklyMail} from './lib/weekly-mail-check.mjs';

const directory='.private/weekly-health',stateBranch='codex/weekly-health-state';
const repository=process.env.GITHUB_REPOSITORY||'r4ph426/design-daily';
if(!/^[\w.-]+\/[\w.-]+$/.test(repository))throw new Error('Invalid repository identity.');
const read=async(file,fallback)=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){if(error.code==='ENOENT')return fallback;throw error;}};
const output=async values=>{if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,Object.entries(values).map(([k,v])=>`${k}=${v}`).join('\n')+'\n');};
async function api(path,{allowMissing=false}={}) {
  if(!process.env.GITHUB_TOKEN)throw new Error('GitHub authorization is required to inspect crawl health.');
  const response=await fetch(`https://api.github.com/repos/${repository}/${path}`,{headers:{authorization:`Bearer ${process.env.GITHUB_TOKEN}`,accept:'application/vnd.github+json'},redirect:'error',signal:AbortSignal.timeout(20000)});
  if(allowMissing&&response.status===404)return null;
  if(!response.ok)throw new Error(`GitHub health inspection failed (HTTP ${response.status}).`);
  return response.json();
}
const safeRun=run=>({id:run.id,status:run.status,conclusion:run.conclusion,createdAt:run.created_at,startedAt:run.run_started_at,url:`https://github.com/${repository}/actions/runs/${run.id}`});

async function discover() {
  const runs=await api('actions/workflows/publish.yml/runs?branch=main&per_page=30');
  let selected=null,healthArtifact=null;
  for(const run of runs.workflow_runs||[]){
    if(run.head_branch!=='main'||run.head_repository?.full_name!==repository||!['schedule','workflow_dispatch'].includes(run.event))continue;
    const {artifacts=[]}=await api(`actions/runs/${run.id}/artifacts`);
    if(artifacts.some(a=>a.name==='weekly-review-validation'&&!a.expired))continue;
    selected=safeRun(run);healthArtifact=artifacts.find(a=>a.name==='weekly-crawl-health'&&!a.expired);
    if(run.status==='completed'&&run.conclusion!=='success'){
      const {jobs=[]}=await api(`actions/runs/${run.id}/jobs`);
      selected.failedStep=jobs.flatMap(j=>j.steps||[]).find(s=>s.conclusion==='failure')?.name||'';
    }
    break;
  }
  await writeFile(`${directory}/crawl-run.json`,JSON.stringify(selected,null,2)+'\n',{mode:0o600});
  await output({crawl_run_id:selected?.id||'',has_health_artifact:!!healthArtifact});
}

async function loadState() {
  const ref=await api(`git/ref/heads/${stateBranch}`,{allowMissing:true});
  if(!ref)return {state:parseAlertState(null),parent:null};
  const result=await api(`contents/state.json?ref=${encodeURIComponent(stateBranch)}`);
  if(result.encoding!=='base64'||result.size>200000)throw new Error('Invalid weekly alert state file.');
  return {state:parseAlertState(JSON.parse(Buffer.from(result.content,'base64').toString('utf8'))),parent:ref.object.sha};
}

async function prepare() {
  const [stored,run,fromArtifact,fromRepository,edition]=await Promise.all([
    loadState(),read(`${directory}/crawl-run.json`,null),read(`${directory}/current-crawl/health.json`,null),read('data/weekly-health.json',null),read('public/data/latest.json',null)
  ]);
  const assessment=assessWeeklyHealth({health:fromArtifact||fromRepository,edition,run});
  const plan=planWeeklyAlert(assessment,stored.state,{runId:process.env.GITHUB_RUN_ID||'0',runAttempt:process.env.GITHUB_RUN_ATTEMPT||'1'});
  await writeFile(`${directory}/plan.json`,JSON.stringify({assessment,plan,parent:stored.parent},null,2)+'\n',{mode:0o600});
  await writeFile(`${directory}/assessment.json`,JSON.stringify(assessment,null,2)+'\n',{mode:0o600});
  const message=weeklyHealthEmail(assessment);
  await writeFile(`${directory}/preview.html`,message.html,{mode:0o600});
  await writeFile(`${directory}/preview.txt`,message.text,{mode:0o600});
  await output({should_send:plan.action==='send',action:plan.action,status:assessment.status});
  const summary=`## Weekly crawl early warning\n\nStatus: ${assessment.status}. Alert action: ${plan.action}.\n\n${Object.entries(assessment.metrics).map(([k,v])=>`- ${k}: ${v??'Unavailable'}`).join('\n')}\n\n${assessment.reasons.map(r=>`- ${r.detail} ${r.next}`).join('\n')}\n`;
  if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,summary);
  console.log(`Weekly health: ${assessment.status}; alert action: ${plan.action}.`);
  for(const reason of assessment.reasons)console.log(`${reason.code}: ${reason.detail}`);
}


async function deliver() {
  if(process.env.GITHUB_ACTIONS!=='true'||process.env.GITHUB_REF!=='refs/heads/main'||process.env.WEEKLY_HEALTH_SEND_ALLOWED!=='true')throw new Error('Weekly alert delivery is restricted to the trusted main workflow.');
  const saved=await read(`${directory}/plan.json`,null);
  if(!saved)throw new Error('A prepared health assessment is required.');
  const result=await deliverWeeklyAlert(saved.plan,saved.assessment,{persist:createAlertStateStore(saved.parent)});
  console.log(result==='accepted'?'Weekly early warning accepted by Brevo; inbox delivery is not yet confirmed.':`Weekly alert action: ${result}. No email sent.`);
}

async function main(){
  await mkdir(directory,{recursive:true,mode:0o700});
  if(process.argv.includes('--discover'))return discover();
  if(process.argv.includes('--prepare'))return prepare();
  if(process.argv.includes('--deliver'))return deliver();
  if(process.argv.includes('--check-mail')){const checked=await checkWeeklyMail();console.log(`Existing weekly email sender verified for ${checked.recipientCount} recipient(s). No email sent.`);return;}
  throw new Error('Expected --discover, --prepare, --check-mail or --deliver.');
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});

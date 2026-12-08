import {execFileSync} from 'node:child_process';
import {parseAlertState} from './weekly-health.mjs';
const stateBranch='codex/weekly-health-state';

export function createAlertStateStore(initialParent,{directory=process.cwd(),remote='origin'}={}) {
  let parent=initialParent;
  const git=(args,input)=>execFileSync('git',args,{input,encoding:'utf8',cwd:directory,stdio:['pipe','pipe','pipe'],env:{...process.env,GIT_AUTHOR_NAME:'design-daily bot',GIT_AUTHOR_EMAIL:'design-daily-bot@users.noreply.github.com',GIT_COMMITTER_NAME:'design-daily bot',GIT_COMMITTER_EMAIL:'design-daily-bot@users.noreply.github.com'}}).trim();
  return async value=>{
    const state=parseAlertState(value);
    try{
      if(parent){
        if(!/^[a-f0-9]{40}$/.test(parent))throw new Error();
        git(['fetch','--no-tags','--depth=1',remote,`refs/heads/${stateBranch}`]);
        if(git(['rev-parse','FETCH_HEAD'])!==parent)throw new Error();
      }
      const blob=git(['hash-object','-w','--stdin'],JSON.stringify(state,null,2)+'\n');
      const tree=git(['mktree'],`100644 blob ${blob}\tstate.json\n`);
      const commit=git(['commit-tree',tree,...(parent?['-p',parent]:[]),'-m','Record weekly crawl alert state']);
      // Separate orphan branch with dates/status only. No main commits or Pages runs.
      // Concurrent changes reject this normal fast-forward push before sending.
      git(['push',remote,`${commit}:refs/heads/${stateBranch}`]);
      parent=commit;
    }catch{throw new Error('The durable weekly alert checkpoint could not be saved. No uncheckpointed email may be sent.');}
  };
}


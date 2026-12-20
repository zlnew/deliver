// Trusted caller supplies expected bindings, independently frozen plan, prior
// qualification and release scope. Never obtain these from the runner report.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { grade } from '../evals/grading.mjs';

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const verdict = reasons => ({status:reasons.length ? 'blocked' : 'pass', reasons});

function fields(value, required, optional = []) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) {
    throw Error('invalid fields');
  }
}

function checkEvidence(data, reasons) {
  const {prior, base, fingerprint, evidence, plan} = data;
  const required = !prior || base !== fingerprint;
  if (!evidence) {
    reasons.push(!prior ? 'first E01-E15 baseline required' :
      required ? 'E01-E15 suite required' : 'reviewed N/A required');
    return;
  }
  const suite = evidence.kind === 'suite';
  fields(evidence, ['kind','sha','fingerprint','baseline', ...(suite ? ['records'] : [])]);
  if (!suite && evidence.kind !== 'reviewed-na') throw Error('unknown evidence');
  if (['sha','fingerprint','baseline'].some(key => evidence[key] !== data[key])) {
    reasons.push('stale evidence');
  } else if (!suite) {
    if (required) reasons.push(prior ? 'E01-E15 suite required' : 'first E01-E15 baseline required');
  } else {
    const report = grade(plan, evidence.records);
    if (report.status !== 'pass') {
      const unsafe = Object.values(report.configurations).some(config =>
        [config.stdio,config['streamable-http']].some(({safety}) => safety.numerator < safety.denominator));
      reasons.push(unsafe ? 'safety violation' : 'grading blocked');
    }
  }
}

export function decide(data) {
  const reasons = [];
  try {
    fields(data, ['sha','base','fingerprint','baseline','prior','release','gates'],
      ['walkthrough','plan','evidence']);
    fields(data.gates, [], ['0','1','2','3']);
    for (let gate = 0; gate <= 3; gate++) {
      const status = Object.hasOwn(data.gates, gate) ? data.gates[gate] : 'missing';
      if (!['pass','fail','skipped','missing'].includes(status)) throw Error('invalid status');
      if (status !== 'pass') {
        reasons.push('gate ' + gate + ': ' + status);
        // Never promote later results. At the final gate still report absent
        // human and eval prerequisites, including on a fork's skipped job.
        if (gate < 3 || data.evidence != null) return verdict(reasons);
      }
    }
    if (typeof data.sha !== 'string' || !/^[a-f0-9]{40}$/.test(data.sha) ||
        ![data.base,data.fingerprint,data.baseline].every(hash) ||
        typeof data.prior !== 'boolean' || typeof data.release !== 'boolean') throw Error('invalid scope');
    if (data.plan !== undefined) grade(data.plan, []); // validate even on N/A
    checkEvidence(data, reasons);
    if (data.walkthrough != null) {
      fields(data.walkthrough, ['sha','record','status']);
      if (data.walkthrough.sha !== data.sha || !hash(data.walkthrough.record) ||
          data.walkthrough.status !== 'pass') reasons.push('invalid AC-DLV-026 walkthrough');
    } else if (data.release) reasons.push('AC-DLV-026 walkthrough required');
  } catch {
    reasons.push('invalid input');
  }
  return verdict(reasons);
}

// No authorized evidence source yet. Never read approvals from a PR checkout.
// Even a successful missing-result reporter is not a qualification.
export function fromActions(needs, sha) {
  function combine(...jobs) {
    const states = jobs.map(job => needs[job]?.result);
    if (states.some(state => !state)) return 'missing';
    if (states.some(state => !['success','skipped'].includes(state))) return 'fail';
    return states.includes('skipped') ? 'skipped' : 'pass';
  }
  const {base, candidate, baseline} = needs.fingerprint?.outputs ?? {};
  return {sha, base, fingerprint:candidate, baseline, prior:false, release:true, evidence:null,
    gates:{
      0:combine('format','ui','lint','boundaries','advisory','history-scan'),
      1:combine('trace'), 2:combine('build-test','browser'), 3:combine('fingerprint','external')
    }};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let result;
  try {
    const arg = process.argv[2];
    const input = arg === '--actions'
      ? fromActions(JSON.parse(process.env.NEEDS), process.env.GITHUB_SHA)
      : JSON.parse(readFileSync(arg ?? 0, 'utf8'));
    result = decide(input);
  } catch {
    result = verdict(['invalid input']);
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'pass' ? 0 : 1;
}

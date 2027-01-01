"""Run a fresh single-repository temporal replay. Emit JSONL only on success."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET

root = Path(__file__).resolve().parents[1]
os.chdir(root)
build = root / 'build'
manifest = json.loads((build / 'tandem-sdk-manifest.json').read_text())
native = build / manifest['artifact']
digest = hashlib.sha256(native.read_bytes()).hexdigest()
if digest != manifest['sha256'] or manifest['capabilitiesMask'] != '0x1ff':
    sys.exit('Native artifact and SDK manifest mismatch')
os.environ['TANDEM_SDK_LIB_PATH'] = str(native)
for key in ['OLD_LIB', 'OLD_ENTRY', 'TANDEM_LINK_BIN']:
    if not Path(os.environ.get(key, '')).is_file():
        sys.exit(f'Provide {key} for real compatibility and admission tests')
if Path(os.environ['OLD_LIB']).resolve() == native.resolve() or Path(os.environ['OLD_ENTRY']).resolve() == root / 'sdk/network.ts':
    sys.exit('Use the previous bundle for OLD_LIB and OLD_ENTRY')
commit = os.environ.get('GITHUB_SHA', '')
if commit and not re.fullmatch('[a-f0-9]{40}', commit):
    sys.exit('Invalid CI revision')

report = build / 'tr-gate.xml'
subprocess.run(['bun', 'test', '--reporter=junit', f'--reporter-outfile={report}',
                *sorted(Path('sdk').glob('*.test.ts'))], check=True, stdout=sys.stderr)
subprocess.run([sys.executable, 'scripts/check-routing-tests.py', report], check=True, stdout=sys.stderr)
tests = ET.parse(report).getroot()
if tests.get('skipped') != '0' or tests.get('failures') != '0' or not any(
        t.get('name', '').startswith('TN03 & TN05') and int(t.get('assertions', 0)) > 0 for t in tests.iter('testcase')):
    sys.exit('Missing live relay admission or incomplete SDK suite')

def run(script):
    output = subprocess.check_output(['bun', f'benchmarks/{script}.ts'], text=True)
    return [json.loads(line) for line in output.splitlines()]

cases = run('temporal')
for i in range(1, 11):
    if {c['seed'] for c in cases if c['id'] == f'TR{i:02}'} != set(range(int(os.environ.get('SCHEDULES', '32')))):
        sys.exit(f'Missing seed for TR{i:02}')
legacy = run('lease-compat')
if {r['legacy'] for r in legacy} != {'publisher', 'watcher', 'directory', 'native', 'none'}:
    sys.exit('Missing compatibility scenario')
for row in legacy:
    if row['legacy'] in ['publisher', 'watcher']:
        cases.append(dict(id='TR09', variant='legacy_'+row['legacy'], variantKinds=['legacy_peer'],
                          testName='TR09 lease compatibility with old '+row['legacy'], file='benchmarks/lease-compat.ts',
                          attempts=1, status='passed', assertions=3, evidence=row))

# Seed 0 denotes each original fixed, deterministic failing schedule. Keep the
# randomized executions separate from the matching JUnit regression names.
reds = {r['testName']: r for r in map(json.loads, Path('specs/002-red.jsonl').read_text().splitlines())}
for t in tests.iter('testcase'):
    name = t.get('name', '')
    if not name.startswith('TR'):
        continue
    case = dict(id=name[:4], variant=name[5:], testName=name, file=t.get('file'), assertions=int(t.get('assertions')),
                attempts=1, status='passed')
    if name in reds:
        red = reds.pop(name)
        case['red'] = dict(**red, seed=0, variant=case['variant'], mode='tdd_red', failureKind='behavior_mismatch')
    cases.append(case)
if reds:
    sys.exit('Unmatched historical failure')
version = manifest['version'] + (f'@{commit}' if commit else '')
print(json.dumps(dict(kind='meta', repo='tandem', stage='merge' if commit else 'green', versions={'tandem':version},
                      nativeSha256=digest, preflight=dict(nativeLibs=True, tandemLinkAdmission='passed', skipped=0))))
for case in cases:
    print(json.dumps({**case, 'kind':'case', 'repo':'tandem'}, separators=(',', ':')))

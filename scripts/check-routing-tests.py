"""Require every declared adaptive routing schedule exactly once in Bun's JUnit output."""
import collections
import pathlib
import re
import sys
import xml.etree.ElementTree as ET

root = pathlib.Path(__file__).resolve().parents[1]
manifest = root / 'specs' / '002-schedules.txt'
expected = manifest.read_text().splitlines()
ids = {f'TR{n:02d}' for n in range(1, 11)}
if len(expected) != len(set(expected)) or {name.split(' ')[0] for name in expected} != ids:
    sys.exit('Missing or duplicate routing schedule declaration')
report = ET.parse(sys.argv[1]).getroot()
seen = collections.Counter()
for case in report.iter('testcase'):
    name = case.get('name', '')
    if not (re.match(r'TR\d+', name) or case.get('file', '').endswith('adaptive-routing.test.ts')):
        continue
    if len(case) or not int(case.get('assertions', '0')):
        sys.exit(f'Skipped, failed or empty schedule: {name}')
    seen[name] += 1
    print(name)
declared = collections.Counter(expected)
if declared != seen:
    sys.exit(f'Missing {declared - seen}, extra or duplicate {seen - declared}')

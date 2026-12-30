#!/usr/bin/env python3
"""Check prospective GitHub source, without printing content or private pattern matches."""
import json, os, re, subprocess, sys
from pathlib import Path
root=Path(__file__).resolve().parent.parent
local=root/'.local/release-scan.json'
raw=os.environ.get('SYNORA_RELEASE_DENYLIST') or (local.read_text() if local.is_file() else '')
if not raw: raise SystemExit('Configure the private source/release denylist first')
patterns=json.loads(raw).get('patterns')
if not isinstance(patterns,list) or not patterns or len(patterns)>200 or any(not isinstance(x,str) or len(x)>200 for x in patterns):raise SystemExit('Invalid denylist')
deny=[re.compile(x,re.I) for x in patterns]
secret=re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bnpm_[A-Za-z0-9]{30,}\b|\bAKIA[A-Z0-9]{16}\b')
forbidden=re.compile(r'(^|/)(?:\.git(?:/|$)|\.env(?:\.|$)|\.npmrc$|\.local(?:/|$)|node_modules(?:/|$)|test-results(?:/|$)|allure-results(?:/|$)|allure-report(?:/|$)|playwright-report(?:/|$)|\.synora-evidence(?:/|$)|coverage(?:/|$)|artifacts(?:/|$)|.*\.local\.[^/]+$)|\.(?:tgz|xlsx|pem|key|log|webm|mp4|zip)$',re.I)
staged='--staged' in sys.argv
if staged:
  paths=subprocess.check_output(['git','ls-files','-z'],cwd=root).decode().split('\0')
else:
  paths=[]
  for name in ['README.md','LICENSE','NOTICE','package.json','package-lock.json','.gitignore','.github','packages','scripts','docs','tests']:
    p=root/name
    if p.is_file():paths.append(name)
    elif p.is_dir():
      for parent,dirs,files in os.walk(p):
        dirs[:]=[d for d in dirs if d not in {'node_modules','dist','.git','.local','test-results','coverage','__pycache__'}]
        paths.extend(str((Path(parent)/f).relative_to(root)) for f in files if f!='.DS_Store')
issues=[];count=0
for rel in paths:
    if not rel:continue
    p=root/rel
    if (rel.startswith('reports/') or forbidden.search(rel) or re.search(r'(?:-attachment\.png$|(?:^|/)case-[a-f0-9]{32}\.png$|(?:^|/)allure\.html$)',rel,re.I)) or p.is_symlink() or any(x.search(rel) for x in deny):issues.append(rel);continue
    if not p.is_file():continue
    raw=subprocess.check_output(['git','show',':'+rel],cwd=root) if staged else p.read_bytes()
    if p.suffix.lower() not in {'.png','.jpg','.jpeg','.woff2','.woff','.ttf','.ico'}:
        s=raw.decode('utf8','ignore')
        # Do not scan pattern-source files containing the high-confidence secret regex against themselves.
        if any(x.search(s) for x in deny) or (rel not in {'scripts/scan-source.py','scripts/verify_tarballs.py'} and secret.search(s)):issues.append(rel)
    count+=1
print('Source candidates:',count,'files;',len(issues),'flagged')
for rel in issues:print(' Review:',rel)
sys.exit(bool(issues))

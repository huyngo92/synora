#!/usr/bin/env python3
"""Inspect the exact npm artifacts without unpacking project data or printing findings."""
import json, os, re, sys, tarfile
from pathlib import Path

def main():
    root=Path(__file__).resolve().parent.parent
    local=root/'.local/release-scan.json'
    raw=os.environ.get('SYNORA_RELEASE_DENYLIST') or (local.read_text() if local.is_file() else '')
    if not raw: raise SystemExit('Configure the private release denylist before packing')
    data=json.loads(raw); patterns=data.get('patterns')
    if not isinstance(patterns,list) or not patterns or len(patterns)>200: raise SystemExit('Invalid private denylist')
    deny=[re.compile(x,re.I) for x in patterns if isinstance(x,str) and len(x)<=200]
    if len(deny)!=len(patterns): raise SystemExit('Invalid private denylist pattern')
    secret=re.compile(r'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bnpm_[A-Za-z0-9]{30,}\b|\bAKIA[A-Z0-9]{16}\b')
    forbidden=re.compile(r'(^|/)(?:\.env(?:\.|$)|\.npmrc$|\.local(?:/|$)|node_modules(?:/|$)|test-results(?:/|$)|allure-results(?:/|$)|allure-report(?:/|$)|playwright-report(?:/|$)|\.synora-evidence(?:/|$)|coverage(?:/|$)|.*\.local\.[^/]+$)|\.(?:tgz|xlsx|pem|key|webm|mp4|zip)$',re.I)
    license_file=root/'LICENSE'
    if not license_file.is_file(): raise SystemExit('Framework LICENSE is missing')
    expected_license=license_file.read_bytes()
    failed=False
    for arg in sys.argv[1:]:
        file=Path(arg); issues=[]; count=0; meta=None; license_copy=None; notice_copy=None
        with tarfile.open(file,'r:gz') as t:
            for m in t:
                if not m.name.startswith('package/') or '..' in m.name.split('/') or m.issym() or m.islnk():issues.append('unsafe member');continue
                if not m.isfile():continue
                count+=1;name=m.name.removeprefix('package/');raw=t.extractfile(m).read()
                if forbidden.search(name) or re.search(r'(?:-attachment\.png$|(?:^|/)case-[a-f0-9]{32}\.png$|(?:^|/)allure\.html$)',name,re.I) or re.match(r'^(?:reports|data|configs?|flows|suites|test-results|fixtures|tests|src/tests|dist/tests)(?:/|$)',name,re.I):
                    issues.append('forbidden path '+name);continue
                if name=='LICENSE': license_copy=raw
                if name=='NOTICE': notice_copy=raw
                if name=='package.json':
                    try:meta=json.loads(raw)
                    except ValueError:issues.append('invalid manifest')
                text=raw.decode('utf8','ignore')
                if any(r.search(name) or r.search(text) for r in deny) or secret.search(text):
                    issues.append('private identity/credential pattern candidate in '+name)
        if not meta or not re.fullmatch(r'@synora-test/(core|studio|web|api|db|mobile|master|mcp)',meta.get('name','')) or meta.get('license')!='Apache-2.0' or not meta.get('files') or meta.get('private'):
            issues.append('invalid scoped release manifest')
        if license_copy != expected_license: issues.append('missing or mismatched framework LICENSE')
        if not notice_copy or not notice_copy.strip(): issues.append('missing framework NOTICE')
        print(f"{file.name}: {count} files, {file.stat().st_size} bytes — {'FAIL' if issues else 'PASS'}")
        for issue in issues:print('  '+issue)
        failed=failed or bool(issues)
    return 1 if failed else 0
if __name__=='__main__':sys.exit(main())

"""Add the Saudi engine to site/model/ in 32 MB parts, beside the three-language one."""
import json,hashlib,glob,os
O='../site/model/'; [os.remove(f) for f in glob.glob(O+'sa-*')]; S=32*2**20; F={'words.txt':'../models/sau/vocab.txt'}
for n in('text','mel','voc','step'): F[f'sa-{n}.onnx']=f'sa/{n}8.onnx'; F[f'sa-{n}.data']=f'sa/{n}8.onnx_data'
idx={}
for n,p in F.items():
    b=open(p,'rb').read(); n='sa-'+n if not n.startswith('sa-') else n; parts=[]
    for i in range(0,len(b),S): q=f"{n.replace('.','-')}-{i//S:02d}.bin"; open(O+q,'wb').write(b[i:i+S]); parts.append([q,len(b[i:i+S])])
    idx[n]={'size':len(b),'parts':parts}
m=json.load(open(O+'files.json')); m['saudi']={'version':hashlib.sha256(json.dumps(idx).encode()+open('sa/step8.onnx','rb').read()).hexdigest()[:8],'total':sum(v['size'] for v in idx.values()),'files':idx}
json.dump(m,open(O+'files.json','w'),indent=1); print(m['saudi']['total']/1e6,'MB',m['total']/1e6); import subprocess; print(subprocess.check_output(['du','-shc','--exclude=.git','../site']).decode())

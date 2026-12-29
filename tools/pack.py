"""Cut the engine into 32 MB parts so a phone can resume a broken download."""
import numpy as np,json,os,shutil,hashlib
O='../site/model/'; shutil.rmtree(O,ignore_errors=True); os.makedirs(O)
E=np.fromfile('sm/embed.bin',np.float16).reshape(-1,1024); a=2454+2050
np.concatenate([E[:a],E[a+6561:a+6562],E[a+8194:a+8195],E[-1:]]).tofile('sm/words.bin')
F={'think.onnx':'cb/loop8.onnx','think.pack':'sm/think.pack','plan.json':'sm/plan.json','words.bin':'sm/words.bin','speak.onnx':'sm/dec8.onnx','speak.data':'sm/dec8.onnx_data','read.onnx':'sm/enc4.onnx','read.data':'sm/enc4.onnx_data','tokenizer.json':'cb/tokenizer.json'}
S=32*2**20; idx={}
for n,p in F.items():
    b=open(p,'rb').read(); parts=[]
    for i in range(0,len(b),S): q=f"{n.replace('.','-')}-{i//S:02d}.bin"; open(O+q,'wb').write(b[i:i+S]); parts.append([q,len(b[i:i+S])])
    idx[n]={'size':len(b),'parts':parts}
idx={'version':hashlib.sha256(json.dumps(idx).encode()).hexdigest()[:8],'total':sum(v['size'] for v in idx.values()),'files':idx}
idx['wide']=json.load(open('sm/plan.json'))['size']; json.dump(idx,open(O+'files.json','w'),indent=1); print(idx['total']/1e6,'MB',sum(len(v['parts']) for v in idx['files'].values()),'parts')

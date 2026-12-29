"""Voice engine lookup tables as one plain half-precision file: text, text position, speech, speech position, emotion."""
import onnx,json,numpy as np
from onnx import numpy_helper as nh
I={t.name:nh.to_array(t) for t in onnx.load('cb/embed_tokens.onnx').graph.initializer}
T=[('text','text_emb.weight'),('tpos','text_pos_emb.weight'),('speech','speech_emb.weight'),('spos','speech_pos_emb.weight'),('emo','onnx::MatMul_161')]
off=0; idx={}; f=open('sm/embed.bin','wb')
for k,n in T: a=I[n].astype(np.float16); a.tofile(f); idx[k]=[off,a.shape[0]]; off+=a.size
print(idx,off*2)

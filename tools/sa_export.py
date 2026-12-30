"""The Saudi engine for the phone. The part of each layer that only depends on the step number (40% of the weights)
is worked out here once for the fixed 7 steps, so the phone downloads a small table in its place."""
import os,sys,math,numpy as np,torch,torch.nn as nn,torch.nn.functional as F,warnings; warnings.filterwarnings('ignore')
sys.path.insert(0,os.environ.get('SADA','..')); from engine import Engine
from f5_tts.model.utils import get_epss_timesteps
E=Engine(); tf=E.model.transformer.float().eval(); STEPS=7
t=get_epss_timesteps(STEPS,'cpu',torch.float32); t=t-1.*(torch.cos(torch.pi/2*t)-1+t); np.save('sa/t.npy',t.numpy())
MAXT=2400
class Step(nn.Module):
    def __init__(s):
        super().__init__(); s.inp=tf.input_embed; s.blocks=tf.transformer_blocks; s.out=tf.proj_out
        with torch.no_grad():
            e=tf.time_embed(t[:-1]); s.register_buffer('mod',torch.stack([b.attn_norm.linear(F.silu(e)).view(STEPS,6,1,1024) for b in s.blocks],1)); s.register_buffer('modo',tf.norm_out.linear(F.silu(e)).view(STEPS,2,1,1024))
            fr=tf.rotary_embed.forward_from_seq_len(MAXT)[0]; fr=fr[0] if fr.ndim==3 else fr; s.register_buffer('co',fr[:,::2].cos()); s.register_buffer('si',fr[:,::2].sin())
        for b in s.blocks: b.attn_norm.linear=None
        s.norm=nn.LayerNorm(1024,elementwise_affine=False,eps=1e-6)
    def forward(s,x,cond,text,k):
        B,T=cond.shape[0],cond.shape[1]; h=s.inp.proj(torch.cat([x.expand(B,-1,-1),cond,text],-1)); c=s.inp.conv_pos_embed.conv1d(h.permute(0,2,1)).permute(0,2,1); h=h+c
        m=s.mod[k]; co,si=s.co[:T],s.si[:T]
        def rot(a): a=a.view(B,-1,16,32,2); p,q=a[...,0],a[...,1]; C,S=co[None,:,None],si[None,:,None]; return torch.stack([p*C-q*S,q*C+p*S],-1).view(B,-1,16,64)
        for i,b in enumerate(s.blocks):
            sa,ca,ga,sm,cm,gm=m[i].unbind(0); n=s.norm(h)*(1+ca)+sa
            q=rot(b.attn.to_q(n)).permute(0,2,1,3); y=rot(b.attn.to_k(n)).permute(0,2,3,1); v=b.attn.to_v(n).view(B,-1,16,64).permute(0,2,1,3)
            a=torch.softmax(q@y/8.,-1)@v; h=h+ga*b.attn.to_out[0](a.permute(0,2,1,3).reshape(B,-1,1024)); h=h+gm*b.ff(s.norm(h)*(1+cm)+sm)
        c,sh=s.modo[k].unbind(0); return s.out(s.norm(h)*(1+c)+sh)
class Text(nn.Module):
    def __init__(s): super().__init__(); s.e=tf.text_embed; s.register_buffer('f',tf.text_embed.freqs_cis[:MAXT].clone())
    def forward(s,ids):     # 0 = filler
        keep=(ids!=0).unsqueeze(-1).float(); o=[]
        for z in (ids,torch.zeros_like(ids)):
            h=(s.e.text_embed(z)+s.f[:ids.shape[1]])*keep
            for b in s.e.text_blocks: h=b(h)*keep
            o.append(h)
        return torch.cat(o)
if __name__=='__main__':
    torch.manual_seed(0); T=400; x=torch.randn(1,T,100); cond=torch.randn(1,T,100); ids=torch.zeros(1,T,dtype=torch.long); ids[0,:60]=torch.randint(1,2000,(60,))
    with torch.no_grad(): ref=[tf(x=x,cond=cond,text=ids[:,:60]-1,time=t[k],cfg_infer=True) for k in (0,5)]
    te=Text().eval(); st=Step().eval()
    with torch.no_grad():
        e=te(ids); c2=torch.cat([cond,torch.zeros_like(cond)])
        for k,r in zip((0,5),ref): print('same as the original?',float((st(x,c2,e,torch.tensor(k))-r).abs().max()),float(r.abs().max()))
        torch.onnx.export(te,(ids,),'sa/text.onnx',input_names=['ids'],output_names=['text'],dynamic_axes={'ids':{1:'t'},'text':{1:'t'}},opset_version=17,dynamo=False)
        torch.onnx.export(st,(x,c2,e,torch.tensor(k)),'sa/step/step.onnx' ,input_names=['x','cond','text','k'],output_names=['v'],dynamic_axes={'x':{1:'t'},'cond':{0:'b',1:'t'},'text':{0:'b',1:'t'},'v':{0:'b',1:'t'}},opset_version=17,dynamo=False)
        voc=E.vocoder; mel=torch.randn(1,100,50); fe=voc.backbone(mel); print('vocos head',type(voc.head).__name__,voc.head.istft.padding,sum(p.numel() for p in voc.parameters())/1e6)

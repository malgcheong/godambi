"""기존 담비의 뼈대·UV를 보존해 볼/귀와 색을 정리한다.
Blender -b -t 2 -P tools/dambi/polish.py -- public/dambi-rig6.glb public/dambi-rig7.glb
Blender 좌표: 앞 +X, 위 +Z. 원본을 항상 입력으로 사용한다.
"""
import bpy, sys, numpy as np
src,dst=sys.argv[sys.argv.index('--')+1:]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
o=next(o for o in bpy.context.scene.objects if o.type=='MESH' and o.vertex_groups)
me=o.data
co=np.array([v.co[:] for v in me.vertices])
img=next(n.image for n in me.materials[0].node_tree.nodes if n.type=='TEX_IMAGE')
w,h=img.size
px=np.array(img.pixels[:],np.float32).reshape(h,w,4)
me.calc_loop_triangles()
uv=np.array([l.uv[:] for l in me.uv_layers.active.data])
P=np.zeros((h,w,3),np.float32); valid=np.zeros((h,w),bool)
head_groups={g.index for g in o.vertex_groups if g.name in ('Head','FacialBone','L_Eye','R_Eye')}
head_w=np.array([sum(g.weight for g in v.groups if g.group in head_groups) for v in me.vertices])
H=np.zeros((h,w),np.float32)
for t in me.loop_triangles:
 U=uv[list(t.loops)]*[w-1,h-1]; A,B,C=U
 lo=np.maximum(0,np.floor(U.min(0)).astype(int)); hi=np.minimum([w-1,h-1],np.ceil(U.max(0)).astype(int))
 xs,ys=np.meshgrid(np.arange(lo[0],hi[0]+1),np.arange(lo[1],hi[1]+1)); Q=np.stack([xs.ravel(),ys.ravel()],1)
 v0=B-A;v1=C-A;v2=Q-A;d=v0[0]*v1[1]-v1[0]*v0[1]
 if abs(d)<1e-9:continue
 a=(v2[:,0]*v1[1]-v1[0]*v2[:,1])/d;b=(v0[0]*v2[:,1]-v2[:,0]*v0[1])/d
 keep=(a>=-.015)&(b>=-.015)&(a+b<=1.015); Q=Q[keep];a=a[keep];b=b[keep];v=co[list(t.vertices)]
 P[Q[:,1],Q[:,0]]=v[0]*(1-a-b)[:,None]+v[1]*a[:,None]+v[2]*b[:,None];valid[Q[:,1],Q[:,0]]=True
 hw=head_w[list(t.vertices)];H[Q[:,1],Q[:,0]]=hw[0]*(1-a-b)+hw[1]*a+hw[2]*b
# UV 경계 밖도 채워 축소 표시에서 이음매가 보이지 않게 한다.
for _ in range(5):
 acc=np.zeros_like(P);accH=np.zeros_like(H);count=np.zeros((h,w),np.float32)
 for axis,shift in ((0,1),(0,-1),(1,1),(1,-1)):
  ok=np.roll(valid,shift,axis);acc+=np.roll(P,shift,axis)*ok[...,None];count+=ok;accH+=np.roll(H,shift,axis)*ok
 fill=~valid&(count>0);P[fill]=acc[fill]/count[fill,None];H[fill]=accH[fill]/count[fill];valid|=fill
x,y,z=P.transpose(2,0,1)
rgb=px[...,:3].copy();lum=rgb.mean(-1)
def smooth(a,b,v):
 t=np.clip((v-a)/(b-a),0,1);return t*t*(3-2*t)
def tint(mask,color,shade=1):
 global rgb
 rgb=rgb*(1-mask[...,None])+np.array(color)*np.asarray(shade)[...,None]*mask[...,None]
# 목걸이·팔찌처럼 구워진 음영을 덮고 털의 작은 명암만 남긴다.
shade=.94+.06*np.clip(lum/.35,0,1)
tint(valid.astype(float),[.235,.155,.105],shade)
# 배 앞면을 부드러운 노란색으로 밝힌다.
belly_radius=np.sqrt((y/.145)**2+((z-.295)/.165)**2)
belly=(1-smooth(.78,1.12,belly_radius))*smooth(.075,.15,x)*(1-smooth(.46,.50,z))
tint(belly,[1.,.73,.16],shade)
# 손 끝 앞면에 큰 패드 하나와 작은 패드 세 개를 칠한다.
palm=np.zeros((h,w),np.float32)
for cy,cz,ry,rz in ((.357,.531,.015,.019),(.381,.550,.007,.008),(.365,.565,.007,.008),(.345,.564,.007,.008)):
 r=np.sqrt(((np.abs(y)-cy)/ry)**2+((z-cz)/rz)**2)
 palm=np.maximum(palm,1-smooth(.8,1.05,r))
palm*=smooth(.095,.125,x)
tint(palm,[1.,.76,.17])
# 크림색 볼과 안쪽 귀. 눈·코는 아래에서 원래 위치에 그린다.
edge=.751-.030*np.exp(-((np.abs(y)-.108)/.055)**2)
cheek_back=np.maximum(.155,.04+1.4*(z-.60))
cream=smooth(.5,.9,H)*smooth(.55,.59,z)*smooth(cheek_back-.025,cheek_back+.025,x)*(1-smooth(edge-.004,edge+.004,z))
tint(cream,[.96,.875,.70],.98+.02*np.clip(lum,0,1))
inner=smooth(.86,.91,z)*smooth(.60,.80,lum)
tint(inner,[.88,.69,.43])
# 노란색은 앞가슴에만 둔다. 목의 구워진 줄무늬를 덮는다.
width=.17*smooth(.28,.51,z)
bib=smooth(.29,.35,z)*(1-smooth(.58,.61,z))*smooth(.06,.11,x)*(1-smooth(width-.015,width+.01,np.abs(y)))
tint(bib*(1-cream),[1.,.72,.12],.97+.03*np.clip(lum,0,1))
# 눈의 바탕을 정리한다. 반짝이는 눈은 앱에서 같은 위치에 붙인다.
for ex,ey,ez in ((.311,.117,.767),(.312,-.113,.774)):
 eye=1-smooth(.028,.034,np.sqrt((x-ex)**2+(y-ey)**2+(z-ez)**2))
 tint(eye,[.065,.035,.021])
nose=smooth(.30,.34,x)*(1-smooth(.8,1.2,np.sqrt((y/.043)**2+((z-.706)/.026)**2)))
rgb=rgb*(1-nose[...,None])+px[...,:3]*nose[...,None]
# 볼 곡면을 따라 작은 U자 웃음을 그린다.
curve=.642+.038*(y/.065)**2
smile=(1-smooth(.003,.006,np.abs(z-curve)))*(1-smooth(.058,.068,np.abs(y)))*smooth(.28,.33,x)
tint(smile,[.23,.115,.055])
px[...,:3]=np.clip(rgb,0,1);img.pixels=px.ravel().tolist();img.pack()
# 볼을 살짝 넓히고 귀의 길쭉한 끝을 줄여 둥글게 한다.
for i,v in enumerate(me.vertices):
 x,y,z=co[i];cheek=np.exp(-((z-.69)/.075)**2)*np.exp(-((abs(y)-.17)/.085)**2)*float(x>.15)
 v.co.y+=np.sign(y)*.009*cheek
 ear=float(np.clip((z-.87)/.05,0,1))*float(np.clip((abs(y)-.10)/.07,0,1))
 v.co.z-=.018*ear*float(np.clip((z-.90)/.08,0,1))
 v.co.y+=np.sign(y)*.006*ear
# 목걸이처럼 튀어나온 얇은 띠와 매듭을 국소 평활화한다.
# 뼈와 가중치는 그대로 두고 목·가슴의 작은 돌출만 줄인다.
p=np.array([v.co[:] for v in me.vertices])
# UV 이음매의 중복 꼭짓점도 한 덩어리로 움직여 틈이 생기지 않게 한다.
_,first,group=np.unique(np.round(p,5),axis=0,return_index=True,return_inverse=True)
q=p[first].copy();adj=[set() for _ in q]
for e in me.edges:
 a,b=(group[i] for i in e.vertices)
 if a!=b:adj[a].add(b);adj[b].add(a)
x,y,z=q.T
weight=smooth(.43,.50,z)*(1-smooth(.59,.65,z))*smooth(.08,.16,x)*(1-smooth(.13,.20,np.abs(y)))
for _ in range(40):
 avg=np.array([q[list(n)].mean(0) if n else q[i] for i,n in enumerate(adj)])
 q+=(avg-q)*(.45*weight[:,None])
for v,c in zip(me.vertices,q[group]):v.co=c
for p in me.polygons:p.use_smooth=True
bpy.ops.export_scene.gltf(filepath=dst,export_image_format='WEBP',export_image_quality=95,export_animations=False,export_skins=True)
print('Saved',dst,'vertices',len(me.vertices),'bones',len(o.vertex_groups))

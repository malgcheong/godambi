"""Build the accepted Tripo mascot with a small smile morph and an app rig.
Blender -b expressions-baked.blend -P expressions.py -- output.glb
Input is N1 reduced and texture-baked by prepare.py to 16000 triangles.
"""
import bpy,sys,numpy as np
from mathutils import Vector
out=sys.argv[sys.argv.index('--')+1]
o=next(o for o in bpy.context.scene.objects if o.type=='MESH' and o.vertex_groups)
me=o.data;P=np.array([v.co[:] for v in me.vertices]);x,y,z=P.T
# The generated rig places the head in the lower body. Replace it with measured joints.
for mod in list(o.modifiers):o.modifiers.remove(mod)
o.parent=None
for a in list(bpy.context.scene.objects):
 if a!=o:bpy.data.objects.remove(a,do_unlink=True)
for g in list(o.vertex_groups):o.vertex_groups.remove(g)
arm=bpy.data.armatures.new('DambiRig');rig=bpy.data.objects.new('DambiRig',arm);bpy.context.collection.objects.link(rig)
bpy.context.view_layer.objects.active=rig;rig.select_set(True);bpy.ops.object.mode_set(mode='EDIT')
def bone(name,head,tail,parent=None):
 b=arm.edit_bones.new(name);b.head=head;b.tail=tail
 if parent:b.parent=arm.edit_bones[parent]
 return b
bone('Hip',(0,0,.27),(0,0,.33));bone('Pelvis',(0,0,.27),(0,0,.35),'Hip')
bone('Spine01',(0,0,.35),(.02,.02,.46),'Pelvis');bone('Spine02',(.02,.02,.46),(.04,.04,.54),'Spine01')
bone('Neck',(.04,.04,.54),(.08,.07,.6),'Spine02');bone('Head',(.08,.07,.6),(.08,.1,.85),'Neck')
bone('FacialBone',(.3,.08,.66),(.4,.08,.66),'Head')
for name,at in [('L_Eye',(.383,.201,.734)),('R_Eye',(.384,-.039,.694))]:bone(name,at,(at[0]+.025,at[1],at[2]),'Head')
arm_data={
 'L':(np.array([.16,.26,.47]),np.array([.2,.345,.51]),np.array([.23,.43,.56])),
 'R':(np.array([.15,-.16,.38]),np.array([.17,-.235,.42]),np.array([.19,-.31,.46]))}
for side,(a,b,c) in arm_data.items():
 bone(side+'_Upperarm',a,b,'Spine02');bone(side+'_Forearm',b,c,side+'_Upperarm')
for side,yy in [('L',.13),('R',-.11)]:bone(side+'_Thigh',(.03,yy,.17),(.07,yy,.03),'Pelvis')
bpy.ops.object.mode_set(mode='OBJECT')
def smooth(a,b,v):
 t=np.clip((v-a)/(b-a),0,1);return t*t*(3-2*t)
# Head follows its silhouette, not a horizontal cut through the raised hands.
head=smooth(.48,.57,z-.17*(y-.08))*smooth(-.13,-.04,x)
head=np.maximum(head,smooth(.26,.32,x)*smooth(.42,.50,z-.17*(y-.08)))
tail=1-smooth(-.18,-.10,x)
weights={};arms=np.zeros(len(P))
for side,(a,b,c) in arm_data.items():
 u=c-a;u/=np.linalg.norm(u);t=(P-a)@u
 dist=np.linalg.norm((P-a)-t[:,None]*u,axis=1)
 w=(1-smooth(.11,.16,dist))*smooth(-.04,.025,t)*(1-head*(1-smooth(.02,.07,t)))*(1-tail)
 bend=smooth(-.025,.025,(P-b)@u)
 weights[side+'_Upperarm']=w*(1-bend);weights[side+'_Forearm']=w*bend;arms+=w
legs=np.zeros(len(P))
for side,sign in [('L',1),('R',-1)]:
 w=(1-smooth(.09,.18,z))*smooth(-.02,.04,y*sign)*(1-tail)*(1-head)*(1-arms)
 weights[side+'_Thigh']=w;legs+=w
weights['Head']=head*(1-tail)*(1-np.clip(arms,0,1))
rest=np.clip(1-arms-legs-weights['Head'],0,1)
spine=smooth(.24,.43,z)*(1-tail)
weights['Spine01']=rest*spine;weights['Pelvis']=rest*(1-spine)
for name,w in weights.items():
 g=o.vertex_groups.new(name=name)
 for i in np.nonzero(w>.001)[0]:g.add([int(i)],float(w[i]),'REPLACE')
o.parent=rig;mod=o.modifiers.new('Rig','ARMATURE');mod.object=rig
bpy.context.view_layer.objects.active=o;bpy.ops.object.select_all(action='DESELECT');o.select_set(True)
bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL',limit=4);bpy.ops.object.vertex_group_normalize_all(lock_active=False)
# Texture-space positions let each expression replace only its facial region.
me.calc_loop_triangles()
img=next(n.image for n in me.materials[0].node_tree.nodes if n.type=='TEX_IMAGE')
w,h=img.size;px=np.array(img.pixels[:],np.float32).reshape(h,w,4)
uv=np.array([l.uv[:] for l in me.uv_layers.active.data]);pos=np.zeros((h,w,3));valid=np.zeros((h,w),bool)
for tri in me.loop_triangles:
 U=uv[list(tri.loops)]*[w-1,h-1];A,B,C=U
 lo=np.maximum(0,np.floor(U.min(0)).astype(int));hi=np.minimum([w-1,h-1],np.ceil(U.max(0)).astype(int))
 xs,ys=np.meshgrid(np.arange(lo[0],hi[0]+1),np.arange(lo[1],hi[1]+1));Q=np.stack([xs.ravel(),ys.ravel()],1)
 e=B-A;f=C-A;d=e[0]*f[1]-f[0]*e[1]
 if abs(d)<1e-9:continue
 v=Q-A;a=(v[:,0]*f[1]-f[0]*v[:,1])/d;b=(e[0]*v[:,1]-v[:,0]*e[1])/d
 keep=(a>=-.01)&(b>=-.01)&(a+b<=1.01);Q=Q[keep];a=a[keep];b=b[keep];T=P[list(tri.vertices)]
 pos[Q[:,1],Q[:,0]]=T[0]*(1-a-b)[:,None]+T[1]*a[:,None]+T[2]*b[:,None];valid[Q[:,1],Q[:,0]]=True
for _ in range(5):
 acc=np.zeros_like(pos);cnt=np.zeros((h,w))
 for ax,sh in ((0,1),(0,-1),(1,1),(1,-1)):
  ok=np.roll(valid,sh,ax);acc+=np.roll(pos,sh,ax)*ok[...,None];cnt+=ok
 fill=~valid&(cnt>0);pos[fill]=acc[fill]/cnt[fill,None];valid|=fill
# Flatten the mouth cavity forward onto the surrounding muzzle, without shrinking the cheeks.
def mouth_mask(q):
 x,y,z=q.T;dy=y-.075;zz=z-.17*dy
 return smooth(.15,.24,x)*(1-smooth(.090,.120,np.abs(dy)))*smooth(.47,.51,zz)*(1-smooth(.637,.655,zz))
flat=pos.reshape(-1,3);mouth=mouth_mask(flat).reshape(h,w)*valid
mx,my,mz=pos.transpose(2,0,1);dy=my-.075;zz=mz-.17*dy
cream=np.median(px[valid&(mx>.35)&(zz>.57)&(zz<.65)&(np.abs(dy)>.11)&(np.abs(dy)<.16),:3],axis=0)
print('CREAM',cream)
# Fit the surrounding cream muzzle instead of placing a flat plate in front of it.
dz=zz-.60;rr=(dy/.09)**2+(dz/.07)**2
fit=valid&(mx>.29)&(px[...,:3].min(2)>.6)&(rr>1)&(rr<3)&(np.abs(dy)<.16)&(dz<.065)&(dz>-.10)
A=np.stack([np.ones_like(dy),dy,dz,dy*dy,dy*dz,dz*dz],axis=-1)
coeff=np.linalg.lstsq(A[fit],mx[fit],rcond=None)[0]
print('MUZZLE',coeff)
def muzzle(dy,dz):
 return coeff[0]+coeff[1]*dy+coeff[2]*dz+coeff[3]*dy*dy+coeff[4]*dy*dz+coeff[5]*dz*dz
# Keep the same readable closed smile on the body overlay and muzzle cover.
def smile_ink(dy,zz):
 curve=.583+.020*(dy/.075)**2
 return (1-smooth(.003,.006,np.abs(zz-curve)))*(1-smooth(.067,.079,np.abs(dy)))
smile_color=np.array([.10,.035,.012])
line=smile_ink(dy,zz)
mouthrgb=cream[None,None,:]*(1-line[...,None])+smile_color*line[...,None]
from pathlib import Path
outpath=Path(out)
def overlay(name,rgb,mask):
 im=bpy.data.images.new(name,w,h,alpha=True);pixels=np.concatenate([np.broadcast_to(rgb,(h,w,3)),mask[...,None]],axis=2)
 im.pixels=pixels.ravel().tolist();im.file_format='PNG';im.filepath_raw=str(outpath.with_name(name+'.png'));im.save()
overlay('dambi-mouth',mouthrgb,mouth)
o.shape_key_add(name='Basis')
close=o.shape_key_add(name='MouthClosed',from_mix=False)
m=mouth_mask(P);D=y-.075;Z=z-.17*D-.60;target=muzzle(D,Z)-.001
for i,v in enumerate(close.data):v.co.x+=float(m[i]*(target[i]-x[i]))
# Eye closure uses the existing eye locations, replaces their black texture, and flattens their bulge.
eye_key=o.shape_key_add(name='EyesClosed',from_mix=False);eye_alpha=np.zeros((h,w));eye_rgb=np.zeros((h,w,3))
for ex,ey,ez in ((.383,.201,.734),(.384,-.039,.694)):
 def emask(q):
  X,Y,Z=q.T;rr=np.sqrt(((Y-ey)/.071)**2+((Z-ez-.17*(Y-ey))/.057)**2)
  return (1-smooth(.85,1.16,rr))*smooth(.20,.28,X)
 alpha=emask(flat).reshape(h,w)*valid
 # Sample fur above each eye instead of copying baked eye highlights.
 near=valid&(mx>.30)&(np.abs(my-ey)<.045)&(mz>ez+.06)&(mz<ez+.09)
 fur=np.median(px[near,:3],axis=0)
 eyeline=ez-.012+.012*((my-ey)/.048)**2+.17*(my-ey)
 ink=(1-smooth(.0015,.0035,np.abs(mz-eyeline)))*(1-smooth(.040,.050,np.abs(my-ey)))
 rgb=fur[None,None,:]*(1-ink[...,None])+np.array([.12,.06,.03])*ink[...,None]
 use=alpha>eye_alpha;eye_rgb[use]=rgb[use];eye_alpha=np.maximum(eye_alpha,alpha)
 m=emask(P);target=np.minimum(x,.389-1.5*(y-ey)**2-1.5*(z-ez)**2)
 for i,v in enumerate(eye_key.data):v.co.x+=float(m[i]*(target[i]-x[i]))
overlay('dambi-eyes',eye_rgb,eye_alpha)
# A smooth cream surface sits just in front of the open mouth. Its soft transparent
# edge follows the muzzle; a closed-mouth expression does not fold the cavity mesh.
N=40;verts=[];faces=[]
for j in range(N+1):
 for i in range(N+1):
  dy=(i/N-.5)*.22;dz=(j/N-.5)*.19
  verts.append((muzzle(dy,dz-.01)+.001,.075+dy,.59+dz+.17*dy))
for j in range(N):
 for i in range(N):
  a=j*(N+1)+i;faces.append((a,a+1,a+N+2,a+N+1))
cm=bpy.data.meshes.new('SmileCover');cm.from_pydata(verts,[],faces);cm.update()
cover=bpy.data.objects.new('SmileCover',cm);bpy.context.collection.objects.link(cover)
uvlayer=cm.uv_layers.new(name='UVMap')
for loop in cm.loops:
 k=loop.vertex_index;uvlayer.data[loop.index].uv=(k%(N+1)/N,k//(N+1)/N)
ci=bpy.data.images.new('closed-smile',512,512,alpha=True)
u,v=np.meshgrid(np.linspace(0,1,512),np.linspace(0,1,512));dy=(u-.5)*.22;dz=(v-.5)*.19
radius=np.sqrt((dy/.108)**2+(dz/.088)**2);alpha=1-smooth(.85,1,radius)
alpha*=1-smooth(.638,.657,.59+dz)*(1-smooth(.025,.05,np.abs(dy)))
line=smile_ink(dy,.59+dz)
rgb=cream[None,None,:]*(1-line[...,None])+smile_color*line[...,None]
ci.pixels=np.concatenate([rgb,alpha[...,None]],axis=2).ravel().tolist();ci.pack()
mat=bpy.data.materials.new('SmileCover');mat.use_nodes=True;nt=mat.node_tree;bsdf=nt.nodes.get('Principled BSDF');tex=nt.nodes.new('ShaderNodeTexImage');tex.image=ci
nt.links.new(tex.outputs['Color'],bsdf.inputs['Base Color']);nt.links.new(tex.outputs['Alpha'],bsdf.inputs['Alpha']);bsdf.inputs['Roughness'].default_value=.75
mat.surface_render_method='DITHERED';cm.materials.append(mat)
g=cover.vertex_groups.new(name='Head');g.add(list(range(len(verts))),1,'REPLACE');cover.parent=rig;cover.modifiers.new('Rig','ARMATURE').object=rig
for poly in cm.polygons:poly.use_smooth=True
for p in me.polygons:p.use_smooth=True
bpy.ops.export_scene.gltf(filepath=out,export_image_format='WEBP',export_image_quality=95,export_animations=False,export_skins=True,export_morph=True)
print('EXPRESSION MODEL',len(me.vertices),'vertices',len(arm.bones),'bones',list(me.shape_keys.key_blocks.keys()))

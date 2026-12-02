# (펭귄판: 머리 가운데 HC 를 12번째 인자 'x,y,z' 로 받는다. 귀가 없으면 EAR=0.)
# Tripo 수모를 수달 머리 곡면에 맞춰 감싼다(납작하게 누르지 않고, 머리 겉면을 따라가게 다시 편다).
# blender -b -P fit-cap.py -- <otter.glb> <capA.glb> <dst.glb> <그림 접두어> [덮는 각도 82] [뒤로 기울기 20] [틈 0.006] [테두리 도톰함 0.6]
# 결과는 수달 파일 좌표 그대로다(머리뼈에 그대로 붙이면 된다).
import bpy,sys,bmesh,numpy as np,mathutils,math
from mathutils.bvhtree import BVHTree
a=sys.argv[sys.argv.index('--')+1:]; V=mathutils.Vector
otter,capsrc,dst,pre=a[0],a[1],a[2],a[3]
COVER=math.radians(float(a[4]) if len(a)>4 else 82); TILT=math.radians(float(a[5]) if len(a)>5 else 20)
GAP=float(a[6]) if len(a)>6 else 0.006; RIM=float(a[7]) if len(a)>7 else 0.6
EAR=math.radians(float(a[8]) if len(a)>8 else 28); EARAT=math.radians(float(a[9]) if len(a)>9 else 105); EARW=math.radians(float(a[10]) if len(a)>10 else 24)
HC=np.array([float(x) for x in a[11].split(',')]) if len(a)>11 else np.array([0.15,0.0,0.74])   # 머리 가운데(블렌더 좌표: 앞 +x, 위 +z)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=otter)
body=max((o for o in bpy.context.scene.objects if o.type=='MESH' and o.vertex_groups),key=lambda o:len(o.data.vertices))
dg=bpy.context.evaluated_depsgraph_get(); bvh=BVHTree.FromObject(body,dg)
mwb=body.matrix_world
def rhead(d):
    # 바깥에서 안으로 쏘아 가장 바깥 겉면까지의 거리(귀도 덮는다).
    o=V(HC+d*1.5); hit=bvh.ray_cast(mwb.inverted()@o,(mwb.inverted().to_3x3()@V(-d)).normalized())
    if hit[0] is None: return None
    return (np.array(mwb@hit[0])-HC)@d
before=set(bpy.context.scene.objects)
bpy.ops.import_scene.gltf(filepath=capsrc)
ms=[o for o in bpy.context.scene.objects if o not in before and o.type=='MESH']
bpy.ops.object.select_all(action='DESELECT')
for o in ms: o.select_set(True)
bpy.context.view_layer.objects.active=ms[0]
if len(ms)>1: bpy.ops.object.join()
cap=bpy.context.view_layer.objects.active
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM'); bpy.ops.object.transform_apply(location=True,rotation=True,scale=True)
tris=sum(len(p.vertices)-2 for p in cap.data.polygons)
m=cap.modifiers.new('d','DECIMATE'); m.ratio=min(1,24000/tris); bpy.ops.object.modifier_apply(modifier='d')
bm=bmesh.new(); bm.from_mesh(cap.data); bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=0.002); bm.normal_update()
P=np.array([v.co[:] for v in bm.verts])
A=np.c_[2*P,np.ones(len(P))]; x=np.linalg.lstsq(A,(P**2).sum(1),rcond=None)[0]; c=x[:3]; R=math.sqrt(x[3]+c@c)
r=np.linalg.norm(P-c,axis=1); d=(P-c)/r[:,None]
N=np.array([v.normal[:] for v in bm.verts]); out=(N*d).sum(1)
th=np.arccos(np.clip(d[:,2],-1,1)); ph=np.arctan2(d[:,1],d[:,0]); T0=th.max()
# 안쪽 껍데기는 버린다(머리 속에 묻힌다).
kill=[f for f in bm.faces if sum(out[v.index] for v in f.verts)/len(f.verts)<-0.35]
bmesh.ops.delete(bm,geom=kill,context='FACES')
loose=[v for v in bm.verts if not v.link_faces]
bmesh.ops.delete(bm,geom=loose,context='VERTS')
bm.verts.index_update(); bm.verts.ensure_lookup_table(); bm.normal_update()
nall=len(P)
P=np.array([v.co[:] for v in bm.verts]); r=np.linalg.norm(P-c,axis=1); d=(P-c)/r[:,None]
N=np.array([v.normal[:] for v in bm.verts]); out=(N*d).sum(1)
th=np.arccos(np.clip(d[:,2],-1,1)); ph=np.arctan2(d[:,1],d[:,0])
keepi=P
# 매끈한 기준 반지름(테두리·이음매의 도드라짐을 재는 잣대): 테두리 위쪽 띠의 바깥 겉면으로 2차식을 맞춘다.
o_=(out>0.5)&(th<math.radians(120))
co=np.polyfit(th[o_],r[o_],2); ref=np.polyval(co,th)
ratio=r/ref
print('CAP verts',nall,'kept',len(keepi),'R',round(R,3),'T0',round(math.degrees(T0),1),'ratio pct',np.percentile(ratio[out>0.5],[1,50,99]).round(3))
ct,st=math.cos(TILT),math.sin(TILT)
cache={}
def R_at(t,p):
    # 둘레 몇 점을 평균해 귀 둘레의 꺾임을 누그러뜨린다.
    acc=[];
    for dt,dp in ((0,0),(0.05,0),(-0.05,0),(0,0.07),(0,-0.07)):
        tt=max(0.0,t+dt); pp=p+dp
        l=np.array([math.sin(tt)*math.cos(pp),math.sin(tt)*math.sin(pp),math.cos(tt)])
        w=np.array([l[0]*ct-l[2]*st,l[1],l[0]*st+l[2]*ct])   # 축을 뒤(-x)로 기울인다
        h=rhead(w)
        if h is not None: acc.append(h)
    # 평균이 아니라 가장 바깥 값을 쓴다(평균을 쓰면 귀 뿌리에서 수모가 살 밑으로 들어간다).
    return float(np.max(acc)) if acc else 0.3
for v in bm.verts:
    i=v.index; p=ph[i]
    # 귀 둘레에서는 테두리를 귀 위로 끌어올린다(귀는 수모 밖으로 나온다).
    t=th[i]/T0*(COVER-EAR*math.exp(-((abs(p)-EARAT)/EARW)**2))
    l=np.array([math.sin(t)*math.cos(p),math.sin(t)*math.sin(p),math.cos(t)])
    w=np.array([l[0]*ct-l[2]*st,l[1],l[0]*st+l[2]*ct])
    # 도드라짐은 테두리 둘레에서만 살린다. 그 위쪽은 머리 곡면 그대로(Tripo 겉면의 잔주름·틈을 지운다).
    edge=min(1.0,max(0.0,(th[i]/T0-0.86)/0.06))
    rr=(R_at(t,p)+GAP)*(1+(ratio[i]-1)*RIM*edge)
    v.co=V(HC+w*rr)
bm.verts.index_update()
inner=[v for v in bm.verts if th[v.index]/T0<0.9]
for _ in range(6): bmesh.ops.smooth_vert(bm,verts=inner,factor=0.5,use_axis_x=True,use_axis_y=True,use_axis_z=True)
bm.normal_update(); bm.to_mesh(cap.data); bm.free()
bpy.context.view_layer.objects.active=cap; bpy.ops.object.select_all(action='DESELECT'); cap.select_set(True)
tris=sum(len(p.vertices)-2 for p in cap.data.polygons)
m=cap.modifiers.new('d','DECIMATE'); m.ratio=min(1,4000/tris); bpy.ops.object.modifier_apply(modifier='d')
# 줄인 뒤 마무리: 점마다 머리 겉면보다 틈만큼은 바깥에 있게 민다(줄이고 다듬는 사이 살 밑으로 들어간 곳을 꺼낸다).
fixed=0
for v in cap.data.vertices:
    q=np.array(v.co[:])-HC; rr=float(np.linalg.norm(q)); d=q/rr
    worst=0.0
    for dx in (0,0.04,-0.04):
        for dy in (0,0.04,-0.04):
            e=d+np.array([dy*-d[1]+dx*d[2]*d[0], dy*d[0]+dx*d[2]*d[1], -dx*(d[0]**2+d[1]**2)]); e/=np.linalg.norm(e)
            h=rhead(e)
            if h is not None: worst=max(worst,h)
    if worst+GAP>rr: v.co=V(HC+d*(worst+GAP)); fixed+=1
print('PUSHED',fixed,'of',len(cap.data.vertices))
# 겉면의 바늘구멍(Tripo 겉면의 잔 틈)을 메운다. 테두리(큰 고리)는 그대로 둔다.
bm=bmesh.new(); bm.from_mesh(cap.data)
nb=sum(1 for e in bm.edges if e.is_boundary)
bmesh.ops.holes_fill(bm,edges=[e for e in bm.edges if e.is_boundary],sides=12)
bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
print('BOUNDARY edges',nb,'->',sum(1 for e in bm.edges if e.is_boundary))
bm.to_mesh(cap.data); bm.free()
bpy.ops.object.shade_smooth()
mat=bpy.data.materials.new('cap'); mat.use_nodes=True; b=[n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED'][0]
b.inputs['Base Color'].default_value=(0.16,0.35,0.8,1); b.inputs['Roughness'].default_value=0.4
cap.data.materials.clear(); cap.data.materials.append(mat)
for l in list(cap.data.uv_layers): cap.data.uv_layers.remove(l)
Pc=np.array([v.co[:] for v in cap.data.vertices]); print('OUT tris',sum(len(p.vertices)-2 for p in cap.data.polygons),'min',Pc.min(0).round(3),'max',Pc.max(0).round(3))
bpy.ops.export_scene.gltf(filepath=dst,use_selection=True,export_animations=False,export_materials='NONE')

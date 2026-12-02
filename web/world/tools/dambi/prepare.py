# 1단계: 붙이고(weld) 줄인 뒤, 줄이면서 뭉개진 그림을 원본에서 다시 구워(bake) .blend 로 저장.
# blender -b -P s1.py -- <src.glb> <dst.blend>
import bpy,sys,bmesh,numpy as np,mathutils
a=sys.argv[sys.argv.index('--')+1:]; src,dst=a[0],a[1]; TARGET=16000; TEX=1024; SMOOTH=int(a[2]) if len(a)>2 else 16
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
for o in list(bpy.context.scene.objects):
    if o.type=='MESH' and not o.vertex_groups: bpy.data.objects.remove(o)
arm=[o for o in bpy.context.scene.objects if o.type=='ARMATURE'][0]
me=[o for o in bpy.context.scene.objects if o.type=='MESH'][0]
for act in list(bpy.data.actions): bpy.data.actions.remove(act)
arm.animation_data_clear()
for pb in arm.pose.bones: pb.matrix_basis=mathutils.Matrix()
# 원본(그림 굽기의 출처)
hi=me.copy(); hi.data=me.data.copy(); bpy.context.scene.collection.objects.link(hi); hi.parent=None
for mm in list(hi.modifiers): hi.modifiers.remove(mm)
hi.vertex_groups.clear()
bm=bmesh.new(); bm.from_mesh(me.data); n0=len(bm.verts)
bmesh.ops.remove_doubles(bm,verts=bm.verts,dist=1e-6); print('WELD',n0,'->',len(bm.verts))
# Tripo 가 새겨 넣은 잔 긁힘 자국을 지운다(줄이면 얼룩처럼 보인다).
for _ in range(SMOOTH): bmesh.ops.smooth_vert(bm,verts=bm.verts,factor=0.5,use_axis_x=True,use_axis_y=True,use_axis_z=True)
bm.to_mesh(me.data); bm.free()
bpy.context.view_layer.objects.active=me; bpy.ops.object.select_all(action='DESELECT'); me.select_set(True)
tris=sum(len(p.vertices)-2 for p in me.data.polygons)
m=me.modifiers.new('d','DECIMATE'); m.ratio=TARGET/tris
while me.modifiers[0].name!='d': bpy.ops.object.modifier_move_up(modifier='d')
bpy.ops.object.modifier_apply(modifier='d')
bm=bmesh.new(); bm.from_mesh(me.data)
for _ in range(2): bmesh.ops.smooth_vert(bm,verts=bm.verts,factor=0.5,use_axis_x=True,use_axis_y=True,use_axis_z=True)
bmesh.ops.recalc_face_normals(bm,faces=bm.faces)
bm.to_mesh(me.data); bm.free()
print('TRIS',sum(len(p.vertices)-2 for p in me.data.polygons),'verts',len(me.data.vertices))
BAKE=(a[3]!='0') if len(a)>3 else True
if not BAKE:
    bpy.data.objects.remove(hi)
    for im in bpy.data.images:
        if im.size[0]>TEX: im.scale(TEX,TEX)
        if im.size[0]>0: im.pack()
else:
    # 새 UV
    for l in list(me.data.uv_layers): me.data.uv_layers.remove(l)
    me.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15,island_margin=0.004)
    bpy.ops.object.mode_set(mode='OBJECT')
    # 새 재질 + 구울 그림
    img=bpy.data.images.new('dambi-bake',TEX,TEX,alpha=False)
    mat=bpy.data.materials.new('dambi'); mat.use_nodes=True; nt=mat.node_tree
    bsdf=[n for n in nt.nodes if n.type=='BSDF_PRINCIPLED'][0]
    tex=nt.nodes.new('ShaderNodeTexImage'); tex.image=img
    nt.links.new(tex.outputs['Color'],bsdf.inputs['Base Color']); bsdf.inputs['Roughness'].default_value=0.75; bsdf.inputs['Metallic'].default_value=0
    nt.nodes.active=tex
    me.data.materials.clear(); me.data.materials.append(mat)
    s=bpy.context.scene; s.render.engine='CYCLES'; s.cycles.device='CPU'; s.cycles.samples=4
    s.render.bake.use_selected_to_active=True; s.render.bake.cage_extrusion=0.012; s.render.bake.max_ray_distance=0.03; s.render.bake.margin=8
    s.render.bake.use_pass_direct=False; s.render.bake.use_pass_indirect=False; s.render.bake.use_pass_color=True
    am=[mm for mm in me.modifiers if mm.type=='ARMATURE']
    for mm in am: mm.show_viewport=False; mm.show_render=False
    bpy.ops.object.select_all(action='DESELECT'); hi.select_set(True); me.select_set(True); bpy.context.view_layer.objects.active=me
    bpy.ops.object.bake(type='DIFFUSE')
    for mm in am: mm.show_viewport=True; mm.show_render=True
    img.pack(); bpy.data.objects.remove(hi)
P=np.array([v.co[:] for v in me.data.vertices])
names=[g.name for g in me.vertex_groups]
W=np.zeros((len(P),len(names)))
for v in me.data.vertices:
    for g in v.groups: W[v.index,g.group]=g.weight
np.save(dst+'.P.npy',P); np.save(dst+'.W.npy',W); open(dst+'.names','w').write('\n'.join(names))
bpy.ops.wm.save_as_mainfile(filepath=dst)

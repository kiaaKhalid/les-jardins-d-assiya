# Les Jardins d'Assiya — export de la scène Blender vers le site.
#
#   npm run 3d
#   (= Blender -b --disable-autoexec sources/jardins-assiya.blend --python outils/exporter-blender.py)
#
# Écrit frontend/modeles/{villa,site,modeles}.glb et frontend/data/scene.json.
# Repère du site : origine sur l'axe de la rue, à l'entrée des lots ; Blender (x, y, z) devient (x, z, -y) dans Three.js.
import bpy, bmesh, json, math, os, sys
import numpy as np
from mathutils import Matrix, Vector

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODELES = os.path.join(RACINE, "frontend", "modeles")
DONNEES = os.path.join(RACINE, "frontend", "data", "scene.json")
os.makedirs(MODELES, exist_ok=True)

# Tout rendre visible : la scène de travail masque les plantes et exclut les collections modèles.
def tout_montrer(lc):
    lc.exclude = False
    lc.hide_viewport = False
    for e in lc.children:
        tout_montrer(e)
tout_montrer(bpy.context.view_layer.layer_collection)
for o in bpy.data.objects:
    o.hide_viewport = False
    o.hide_set(False)
bpy.context.view_layer.update()
dg = bpy.context.evaluated_depsgraph_get()

centre = bpy.data.objects.get("Centre_Zone_Travail")
INV = centre.matrix_world.inverted() if centre else Matrix.Identity(4)
C = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))   # Blender -> Three.js
CI = C.inverted()

def vers_three(m):
    t = C @ m @ CI
    return [round(t[l][c], 4) for c in range(4) for l in range(4)]       # colonnes d'abord, comme Matrix4.fromArray

def point(v):
    return [round(v.x, 3), round(v.z, 3), round(-v.y, 3)]

sortie = bpy.data.collections.new("Export")
bpy.context.scene.collection.children.link(sortie)

def uv_boite(me):
    """UV en mètres, projetés selon l'axe dominant de chaque face : les matières se posent sans dépliage."""
    n = len(me.loops)
    if not n:
        return
    co = np.empty(len(me.vertices) * 3, dtype=np.float32); me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    vi = np.empty(n, dtype=np.int32); me.loops.foreach_get("vertex_index", vi)
    nf = np.empty(len(me.polygons) * 3, dtype=np.float32); me.polygons.foreach_get("normal", nf); nf = nf.reshape(-1, 3)
    debut = np.empty(len(me.polygons), dtype=np.int32); me.polygons.foreach_get("loop_start", debut)
    total = np.empty(len(me.polygons), dtype=np.int32); me.polygons.foreach_get("loop_total", total)
    axe = np.repeat(np.abs(nf).argmax(axis=1), total)                      # une valeur par coin, dans l'ordre des faces
    ordre = np.concatenate([np.arange(d, d + t) for d, t in zip(debut, total)]) if len(debut) else np.arange(0)
    p = co[vi[ordre]]
    uv = np.empty((n, 2), dtype=np.float32)
    u = np.where(axe == 0, p[:, 1], p[:, 0])                               # face vers x : (y, z) ; sinon x d'abord
    v = np.where(axe == 2, p[:, 1], p[:, 2])                               # face horizontale : (x, y) ; sinon la hauteur
    uv[ordre, 0] = u; uv[ordre, 1] = v
    couche = me.uv_layers.get("UVMap") or me.uv_layers.new(name="UVMap")
    couche.data.foreach_set("uv", uv.reshape(-1))

def orienter(me):
    """Faces tournées vers l'extérieur des volumes ; un plan simple (sol, tapis) regarde vers le haut.
    Le site s'en sert pour dessiner en sombre l'intérieur des murs coupés."""
    bm = bmesh.new(); bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    vues = set()
    for depart in bm.faces:
        if depart.index in vues:
            continue
        ilot, pile, ferme = [], [depart], True
        vues.add(depart.index)
        while pile:
            f = pile.pop(); ilot.append(f)
            for e in f.edges:
                if len(e.link_faces) != 2:
                    ferme = False
                for g in e.link_faces:
                    if g.index not in vues:
                        vues.add(g.index); pile.append(g)
        if not ferme:
            n = Vector((0, 0, 0))
            for f in ilot:
                n += f.normal * f.calc_area()
            if abs(n.z) > max(abs(n.x), abs(n.y)) and n.z < 0:
                for f in ilot:
                    f.normal_flip()
    bm.to_mesh(me); bm.free()

def copie(o, m, archi):
    """Copie d'un objet avec ses modificateurs appliqués, posée dans le repère voulu."""
    try:
        me = bpy.data.meshes.new_from_object(o.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    except RuntimeError:
        return None
    if not len(me.polygons):
        bpy.data.meshes.remove(me); return None
    me.transform(m)
    if m.determinant() < 0:
        me.flip_normals()
    if archi:
        orienter(me)
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
        me.set_sharp_from_angle(angle=math.radians(40))                    # les chanfreins de 12 mm deviennent des arêtes douces
        me.update()
    uv_boite(me)
    c = bpy.data.objects.new(o.name, me)
    sortie.objects.link(c)
    return c

def joindre(objets, nom):
    objets = [o for o in objets if o]
    if not objets:
        return None
    if len(objets) > 1:
        with bpy.context.temp_override(active_object=objets[0], selected_editable_objects=objets, selected_objects=objets):
            bpy.ops.object.join()
    objets[0].name = nom
    objets[0].data.name = nom
    return objets[0]

def geometrie(o):
    return o.type in ("MESH", "FONT", "CURVE") and o.instance_type != "COLLECTION"

def exporter(objets, fichier):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objets:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objets[0]
    chemin = os.path.join(MODELES, fichier)
    bpy.ops.export_scene.gltf(
        filepath=chemin, export_format="GLB", use_selection=True, export_apply=False, export_yup=True,
        export_cameras=False, export_lights=False, export_animations=False, export_texcoords=True, export_normals=True,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=6,
        export_draco_position_quantization=16, export_draco_normal_quantization=10, export_draco_texcoord_quantization=16)
    faces = sum(len(o.data.polygons) for o in objets)
    print(f"EXPORT {fichier} : {len(objets)} objets, {faces} faces, {os.path.getsize(chemin) // 1024} Ko")

col = bpy.data.collections

# 1. La villa type (les 8 lots la répètent) : un maillage par matière, la porte d'entrée à part.
villa = [o for o in col["Villa_Master"].objects if geometrie(o)]
porte = [copie(o, o.matrix_world, True) for o in villa if o.name == "Porte_Pivot"]
corps = joindre([copie(o, o.matrix_world, True) for o in villa if o.name != "Porte_Pivot"], "Villa")
for p in porte:
    if p: p.name = "Porte_Pivot"
exporter([corps] + [p for p in porte if p], "villa.glb")

# 2. Le site : voie, trottoirs, clôtures, entrée, aire de jeux.
site = []
for nom in ("Site_Commun", "Entree_Jardins_Assiya", "Aire_de_Jeux"):
    site.append(joindre([copie(o, INV @ o.matrix_world, True) for o in col[nom].objects if geometrie(o)], nom))
exporter([s for s in site if s], "site.glb")

# 3. Les modèles répétés : palmiers, arbres, plantes, voitures.
modeles = {}
for racine in ("Palmiers_Modeles", "Vegetation_Modeles", "Voitures_Modeles"):
    for c in col[racine].children:
        if c.name == "Gazon_Touffes":
            continue                                                        # le gazon est fait de brins dans le site
        archi = racine == "Voitures_Modeles"
        o = joindre([copie(x, x.matrix_world, archi) for x in c.objects if geometrie(x)], c.name)
        if o:
            modeles[c.name] = o
exporter(list(modeles.values()), "modeles.glb")

# 4. Les positions : lots, plantes, vues, soleil, pièces.
scene = {"note": "Écrit par outils/exporter-blender.py : ne pas modifier à la main.", "villas": [], "plantesVilla": {}, "plantesSite": {}, "vues": [], "pieces": []}
for o in col["Lots_8_Villas"].objects:
    rang = "N" if "_N" in o.name else "S"
    scene["villas"].append({"repere": rang + o.name[-1], "matrice": vers_three(INV @ o.matrix_world)})
scene["villas"].sort(key=lambda v: v["repere"])
gazon = bpy.data.objects.get("Villa_Master__gazon")
if gazon:
    b = [gazon.matrix_world @ Vector(c) for c in gazon.bound_box]
    scene["lot"] = {"min": [round(min(p.x for p in b), 2), round(min(-p.y for p in b), 2)], "max": [round(max(p.x for p in b), 2), round(max(-p.y for p in b), 2)],
                    "note": "Emprise du lot dans le repère de la villa (x, z), en mètres."}
villa_travail = set(col["Villa_Travail"].objects)
maitre = set(col["Villa_Master"].objects)
for o in bpy.data.objects:
    if o.instance_type != "COLLECTION" or not o.instance_collection or o.instance_collection.name not in modeles:
        continue
    if o in villa_travail and o not in maitre:
        continue                                                            # copie de travail du lot N1 : le site répète la villa type
    if o in maitre:
        scene["plantesVilla"].setdefault(o.instance_collection.name, []).append(vers_three(o.matrix_world))
    else:
        scene["plantesSite"].setdefault(o.instance_collection.name, []).append(vers_three(INV @ o.matrix_world))
for o in bpy.data.objects:
    if o.type == "CAMERA" and o.data.type == "PERSP" and o.name not in ("CAM_Visite", "CAM_Approche"):
        m = INV @ o.matrix_world
        devant = (m.to_3x3() @ Vector((0, 0, -1))).normalized()
        pos = m.translation
        d = max(8.0, min(160.0, pos.z / max(0.05, -devant.z))) if devant.z < -0.05 else 30.0
        fov_h = 2 * math.atan(o.data.sensor_width / (2 * o.data.lens))
        scene["vues"].append({"nom": o.name[4:], "position": point(pos), "cible": point(pos + devant * d),
                              "fov": round(math.degrees(2 * math.atan(math.tan(fov_h / 2) * 9 / 16)), 1)})
    if o.type == "LIGHT" and o.data.type == "SUN":
        scene["soleil"] = point((o.matrix_world.to_3x3() @ Vector((0, 0, 1))).normalized())   # vers le soleil
    if o.type == "LIGHT" and o.data.type == "AREA" and o in maitre and not o.name.endswith(".001"):
        scene["pieces"].append({"nom": o.name[2:], "plafond": point(o.matrix_world.translation)})
scene["vues"].sort(key=lambda v: v["nom"])
scene["pieces"].sort(key=lambda p: p["nom"])
# The loading gauge needs each file's size: behind a compressing CDN (Vercel serves .glb as brotli) the
# browser gets no Content-Length, so the download progress events carry no total.
scene["octets"] = {n: os.path.getsize(os.path.join(MODELES, n + ".glb")) for n in ("villa", "site", "modeles")}
with open(DONNEES, "w", encoding="utf-8") as f:
    json.dump(scene, f, ensure_ascii=False, separators=(",", ":"))
print("SCENE", {k: (len(v) if hasattr(v, "__len__") else v) for k, v in scene.items()},
      "plantes site", sum(len(v) for v in scene["plantesSite"].values()), "plantes villa", sum(len(v) for v in scene["plantesVilla"].values()),
      os.path.getsize(DONNEES) // 1024, "Ko")

"""Indexed, vertex-painted Hammer surfaces shared by cliffs and paths."""
from arcade_linux.mapgen import home_sanctuary_vmap as mesh


class Batch:
    """One indexed world mesh per surface family, including all its outlying islands."""

    def __init__(self):
        self.positions, self.colors, self.uv = [], [], []
        self.faces, self.mats, self.mat_ids, self.blend = [], [], [], []

    def vertex(self, x, y, z, color, uv=None, mix=(0,0,0,0)):
        self.positions.append((x, y, z))
        self.blend.append(mix)
        self.uv.append((x/164, -y/164) if uv is None else uv)
        self.colors.append((*color, 1.0))
        return len(self.positions)-1

    def face(self, indices, material):
        if material not in self.mats:
            self.mats.append(material)
        self.faces.append(tuple(indices))
        self.mat_ids.append(self.mats.index(material))

    def mesh(self, name, physics="none", shadow=False, paint=False, separate=None):
        topo = mesh.build_halfedges(len(self.positions), self.faces)
        vertices, faces = topo[1], topo[3]
        normals, tangents = [], []
        for f in self.faces:
            a, b, c = (self.positions[j] for j in f[:3])
            ux, uy, uz = (b[j]-a[j] for j in range(3))
            vx, vy, vz = (c[j]-a[j] for j in range(3))
            normal = mesh._norm3(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx)
            normals.append(normal)
            tangents.append(mesh._tangent(normal, ux, uy, uz, -1))
        count = len(self.faces)
        if paint:
            # Accumulate shared top normals. The separate cliff rim can
            # catch directional light without rounding away the cliff lip.
            vertex_normals = [[0.,0.,0.] for _ in self.positions]
            hard_edges = dict()
            for index,(f, normal) in enumerate(zip(self.faces, normals)):
                if separate and self.mats[self.mat_ids[index]] in separate:
                    hard_edges[index] = normal
                    continue
                for v in f:
                    for k in range(3):
                        vertex_normals[v][k] += normal[k]
            normals = [mesh._norm3(*v) if any(v) else (0,0,1) for v in vertex_normals]
            if separate:
                # The outer cliffs have different texture axes from the road.
                normals = [hard_edges.get(f,normals[v]) for v,f in zip(vertices,faces)]
            tangents = [mesh._tangent(v, 1, 0, 0, -1) for v in normals]
        channels = range(len(vertices)) if separate else vertices if paint else faces
        return mesh.make_poly_mesh_spec(
            (0,0,0), self.positions, self.faces, self.mat_ids, self.mats,
            [self.uv[j] for j in vertices], [normals[j] for j in channels],
            [tangents[j] for j in channels], [self.blend[j] for j in vertices] if paint else None, [(0.25,0.25)]*count,
            [(1,0,0,0)]*count, [(0,-1,0,0)]*count, topo,
            he_tint=[self.colors[j] for j in vertices],
            he_blend1=[(.5,.56,.45,1.)]*len(vertices) if paint else None, physics=physics,
            disable_shadows=int(not shadow), render_to_cubemaps=0, tag=name)

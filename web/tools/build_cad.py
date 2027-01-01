"""Rebuild RKT1 from the team's static-assembly.stl. Requires numpy, scipy, fast-simplification."""
import struct
import sys
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
import fast_simplification

mesh = np.fromfile(sys.argv[1], dtype='3f4,(3,3)f4,u2', offset=84)
vertices, ids = np.unique(mesh['f1'].reshape(-1, 3), return_inverse=True, axis=0)
faces = ids.reshape(-1, 3)
graph = coo_matrix((np.ones(ids.size), (faces.ravel(), np.roll(faces, 1, 1).ravel())),
                   shape=(len(vertices), len(vertices)))
count, labels = connected_components(graph, directed=False)
parts = labels[faces[:, 0]]
points, triangles = [], []
offset = 0
for part in range(count):
    used, local = np.unique(faces[parts == part], return_inverse=True)
    pos = vertices[used].astype(np.float64)
    tri = local.reshape(-1, 3).astype(np.int32)
    # Keep disconnected hardware separate. Allocate extra detail to the nose and fins.
    target = 34000 if pos[:, 2].max() > 300 else 18000 if abs(pos[:, 0]).max() > 70 else 12000
    if len(tri) > target:
        pos, tri = fast_simplification.simplify(pos, tri, target_count=target, agg=5)
    points.append(pos)
    triangles.append(tri + offset)
    offset += len(pos)
v = np.concatenate(points).astype('<f4')
f = np.concatenate(triangles).astype('<u4')
assert f.max() < len(v) and np.isfinite(v).all()
assert np.allclose(v.min(0), vertices.min(0), atol=.5) and np.allclose(v.max(0), vertices.max(0), atol=.5)
print(count, 'components,', len(faces), '->', len(f), 'triangles', v.min(0), v.max(0))
with open(sys.argv[2], 'wb') as out:
    out.write(struct.pack('<4sII', b'RKT1', len(v), len(f)))
    out.write(v.tobytes())
    out.write(f.tobytes())

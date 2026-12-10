import numpy as np


def normalizar(vector):
    v = np.asarray(vector, dtype=np.float32)
    if v.ndim != 1 or not v.size or not np.all(np.isfinite(v)):
        raise ValueError('Representación inválida')
    norma = float(np.linalg.norm(v))
    if not np.isfinite(norma) or norma <= 0:
        raise ValueError('Representación sin norma válida')
    return v / norma


def comparar(vector, galeria, umbral, margen):
    """Un vector por identidad; valores de similitud, nunca porcentajes de certeza."""
    if umbral is None or margen is None:
        return None, None, 'identidad_sin_calibrar'
    if not galeria:
        return None, None, 'galeria_vacia'
    query = normalizar(vector)
    resultados = []
    for identidad, referencia in galeria.items():
        ref = normalizar(referencia)
        if query.shape != ref.shape:
            raise ValueError('Dimensiones de representación incompatibles')
        score = float(np.clip(np.dot(query, ref), -1, 1))
        resultados.append((score, identidad))
    resultados.sort(reverse=True)
    score, identidad = resultados[0]
    if score < umbral:
        return None, score, 'sin_coincidencia'
    if len(resultados) > 1 and score - resultados[1][0] <= margen:
        return None, score, 'coincidencia_ambigua'
    return identidad, score, 'coincidencia_propuesta'

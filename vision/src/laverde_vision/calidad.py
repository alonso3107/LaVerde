"""Controles 2D de calidad; no son prueba de vida ni estimación 3D de pose."""
from math import atan2, degrees, hypot
import cv2
import numpy as np


def evaluar_calidad(imagen, rostro, config):
    parametros = (config.lado_rostro_minimo, config.nitidez_minima, config.luz_minima,
                  config.luz_maxima, config.inclinacion_max_grados, config.asimetria_nariz_maxima)
    if any(v is None for v in parametros):
        return 'calidad_sin_calibrar'
    x, y, ancho, alto = map(float, rostro[:4])
    if min(ancho, alto) < config.lado_rostro_minimo:
        return 'rostro_insuficiente'
    puntos = np.asarray(rostro[4:14]).reshape(5, 2)
    if not np.all((puntos[:, 0] >= x) & (puntos[:, 0] <= x + ancho) &
                  (puntos[:, 1] >= y) & (puntos[:, 1] <= y + alto)):
        return 'puntos_faciales_invalidos'
    ojo1, ojo2, nariz = puntos[:3]
    dx, dy = map(float, ojo2 - ojo1)
    distancia = hypot(dx, dy)
    if distancia < 1:
        return 'puntos_faciales_invalidos'
    inclinacion = degrees(atan2(abs(dy), abs(dx)))
    if inclinacion > config.inclinacion_max_grados:
        return 'inclinacion_excesiva'
    # Proyección sobre el eje de los ojos: aproximación geométrica, no yaw 3D.
    medio = (ojo1 + ojo2) / 2
    asimetria = abs(float(np.dot(nariz - medio, (ojo2 - ojo1) / distancia))) / distancia
    if asimetria > config.asimetria_nariz_maxima:
        return 'asimetria_excesiva'
    recorte = imagen[int(y):int(y + alto), int(x):int(x + ancho)]
    if recorte.size == 0:
        return 'rostro_incompleto'
    gris = cv2.cvtColor(recorte, cv2.COLOR_BGR2GRAY)
    luz = float(np.mean(gris))
    if luz < config.luz_minima:
        return 'iluminacion_insuficiente'
    if luz > config.luz_maxima:
        return 'iluminacion_excesiva'
    if float(cv2.Laplacian(gris, cv2.CV_64F).var()) < config.nitidez_minima:
        return 'nitidez_insuficiente'
    return None

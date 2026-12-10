from pathlib import Path
import hashlib
import json
import cv2


class ModelosOpenCV:
    """YuNet y SFace reales; sin descarga o acceso a BD durante inferencia."""
    def __init__(self, carpeta: Path, manifiesto: Path):
        carpeta = Path(carpeta)
        datos = json.loads(Path(manifiesto).read_text())['modelos']
        rutas = {}
        for fila in datos:
            ruta = carpeta / fila['archivo']
            if ruta.parent != carpeta or ruta.is_symlink() or not ruta.is_file():
                raise ValueError('Ruta de modelo inválida')
            if ruta.stat().st_size != fila['bytes'] or hashlib.sha256(ruta.read_bytes()).hexdigest() != fila['sha256']:
                raise ValueError('Modelo alterado o incompleto')
            rutas[fila['nombre']] = ruta
        cv2.setNumThreads(1)
        # 0.9 filtra detecciones YuNet; no es un umbral de identidad calibrado.
        self.detector = cv2.FaceDetectorYN.create(str(rutas['yunet']), '', (640, 360), 0.9, 0.3, 5000)
        self.reconocedor = cv2.FaceRecognizerSF.create(str(rutas['sface']), '')

    def detectar(self, imagen):
        self.detector.setInputSize((imagen.shape[1], imagen.shape[0]))
        _, filas = self.detector.detect(imagen)
        return [] if filas is None else list(filas)

    def representar(self, imagen, rostro):
        alineado = self.reconocedor.alignCrop(imagen, rostro)
        return self.reconocedor.feature(alineado).reshape(-1)

"""Una fuente controlada por sesión. No reutiliza una trayectoria tras una pérdida."""
from dataclasses import dataclass
from math import isfinite
from uuid import NAMESPACE_URL, uuid5


@dataclass(frozen=True)
class ConfiguracionCruce:
    limite_a: float | None = None
    limite_b: float | None = None
    max_intervalo_s: float | None = None
    max_desplazamiento: float | None = None
    estabilidad: int = 3
    muestras_zona: int = 2

    def __post_init__(self):
        if any(type(v) is not int or v < 2 for v in (self.estabilidad, self.muestras_zona)):
            raise ValueError('Confirmaciones inválidas')
        limites = (self.limite_a, self.limite_b, self.max_intervalo_s, self.max_desplazamiento)
        if any(v is not None and (type(v) not in (float, int) or not isfinite(v)) for v in limites):
            raise ValueError('Configuración de cruce inválida')
        if self.limite_a is not None and not 0 < self.limite_a < 1: raise ValueError('Zona A inválida')
        if self.limite_b is not None and not 0 < self.limite_b < 1: raise ValueError('Zona B inválida')
        if self.limite_a is not None and self.limite_b is not None and self.limite_a >= self.limite_b: raise ValueError('Zonas solapadas')
        if self.max_intervalo_s is not None and not 0 < self.max_intervalo_s <= 30: raise ValueError('Intervalo inválido')
        if self.max_desplazamiento is not None and not 0 < self.max_desplazamiento <= 1: raise ValueError('Desplazamiento inválido')

    @property
    def preparada(self):
        return all(v is not None for v in (self.limite_a, self.limite_b, self.max_intervalo_s, self.max_desplazamiento))


class Seguimiento:
    def __init__(self, captura_id, config=None):
        self.captura_id = captura_id
        self.config = config or ConfiguracionCruce()
        self.secuencia = 0
        self.ultimo_instante = None
        self.reiniciar()

    def reiniciar(self):
        self.identidad = None
        self.consecutivas = 0
        self.zona = None
        self.en_zona = 0
        self.origen = None
        self.origen_secuencia = None
        self.paso_central = False
        self.centro = None

    def actualizar(self, resultado, secuencia, instante):
        if type(secuencia) is not int or secuencia <= self.secuencia or type(instante) not in (int, float) or not isfinite(instante):
            raise ValueError('Orden de observación inválido')
        if self.ultimo_instante is not None and instante < self.ultimo_instante:
            raise ValueError('Reloj monotónico inválido')
        salto = self.secuencia != 0 and secuencia != self.secuencia + 1
        vencida = self.ultimo_instante is not None and self.config.max_intervalo_s is not None and instante - self.ultimo_instante > self.config.max_intervalo_s
        self.secuencia, self.ultimo_instante = secuencia, instante
        if salto or vencida:
            self.reiniciar()
        if resultado.estado != 'propuesta' or not resultado.identidad:
            self.reiniciar()
            return {'estado': 'revision', 'motivo': resultado.motivo, 'cruce': None}
        if not self.config.preparada:
            self.reiniciar()
            return {'estado': 'espera', 'motivo': 'cruce_sin_configurar', 'cruce': None}
        x = resultado.centro_x
        if type(x) not in (float, int) or not isfinite(x) or not 0 <= x <= 1:
            self.reiniciar()
            return {'estado': 'revision', 'motivo': 'centro_invalido', 'cruce': None}
        if resultado.identidad != self.identidad:
            self.reiniciar()
            self.identidad = resultado.identidad
        elif self.centro is not None and abs(x - self.centro) > self.config.max_desplazamiento:
            self.reiniciar()
            return {'estado': 'revision', 'motivo': 'trayectoria_discontinua', 'cruce': None}
        self.centro = x
        self.consecutivas += 1
        zona = 'A' if x <= self.config.limite_a else 'B' if x >= self.config.limite_b else 'C'
        self.en_zona = self.en_zona + 1 if self.zona == zona else 1
        self.zona = zona
        espera = {'estado': 'espera', 'motivo': 'trayectoria_incompleta', 'cruce': None}
        if self.consecutivas < self.config.estabilidad:
            return espera
        if self.origen is None:
            if zona in ('A', 'B') and self.en_zona >= self.config.muestras_zona:
                self.origen, self.origen_secuencia = zona, secuencia
            return espera
        if zona == 'C':
            self.paso_central = True
        elif zona == self.origen:
            # Un retorno al origen cancela el tránsito anterior.
            self.paso_central = False
        elif self.en_zona >= self.config.muestras_zona:
            if not self.paso_central:
                self.reiniciar()
                return {'estado': 'revision', 'motivo': 'cruce_sin_continuidad', 'cruce': None}
            tipo = 'ingreso' if self.origen == 'A' else 'salida'
            id_evento = str(uuid5(NAMESPACE_URL, f'laverde:{self.captura_id}:{self.identidad}:{self.origen_secuencia}:{secuencia}:{tipo}'))
            cruce = {'id': id_evento, 'perfilId': self.identidad, 'tipo': tipo, 'secuencia': secuencia}
            self.origen, self.origen_secuencia, self.paso_central = zona, secuencia, False
            return {'estado': 'propuesta', 'motivo': 'cruce_propuesto', 'cruce': cruce}
        return espera

# La Verde

Prototipo de control de presencia de Minera La Verde.

| Carpeta | Contenido | Tecnología |
|---|---|---|
| [`web/`](web) | Interfaz CSR sin framework (HTML, SCSS modular, módulos JS) | Vanilla JS, Sass |
| [`api/`](api) | API HTTP, sesión HttpOnly, guardias, eventos, presencia y migraciones SQL | Node.js ≥ 24, PostgreSQL 18 |
| [`vision/`](vision) | Servicio de visión: detección, calidad, comparación y seguimiento facial | Python 3.12 |
| [`ci/`](ci) | Verificación de modelos públicos usados por la visión | Python |
| [`.github/workflows/`](.github/workflows) | Pipeline de pruebas | GitHub Actions |

## Uso rápido

```bash
# Web
cd web && npm ci && npm run build && npm test

# API
cd api && npm ci && npm test        # unidad: node --test test/unidad.test.mjs

# Visión
python -m pip install --require-hashes -r vision/requirements-cpu.lock.txt -r vision/requirements-test.lock.txt
PYTHONPATH=vision/src python -m unittest discover -s vision/tests -v
```

`web/publico/` es salida de compilación y no se versiona. Los secretos (`.env`, claves, `*.tfstate`) están excluidos en `.gitignore`.

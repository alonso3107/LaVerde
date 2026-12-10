# Revisión del panel aprobado

- Fecha de referencia: 20/10/2026, Lima.
- Revisión de implementación: `a9247015f0af`.
- Fuente visual: `../../continuidad/diseno/2026-10-20_panel_glass/propuesta_operador_lector.png`.
- Fuente visual: 2009 × 783 píxeles, lámina comparativa con operador y lector. No representa un único viewport de la aplicación.
- Captura de implementación: pendiente; no existe una captura de navegador posterior a estos cambios.
- Estado previsto: guardia abierta, trece personas ficticias, operador y lector; datos reales del laboratorio se conservarán.
- Viewports de comprobación manual: 320×568, 390×844, 768×1024, 1024×768 y 1440×900; zoom 200 %.
- Densidad y normalización: no ejecutadas; faltan capturas a tamaño y estado comparables.

## Comprobaciones completadas

Once pruebas DOM aisladas con LinkeDOM, sin navegador ni servidor real: filtrado de booleanos conservando cero y texto seguro, listado singular, lector sin acciones, búsqueda entre trece personas, confirmación del operador, reintento con UUID estable tras 503 simulado, dispositivo ausente, guardia cerrada, offset de bitácora, menú compacto con atributos de accesibilidad y arranque CSR con sesión existente. Compilación SCSS, imports y sintaxis de la revisión aprobados. Esto no equivale a comprobar CSS renderizado, foco real del navegador o interacción táctil física.

Ensayo real de las dos fases de rsync en carpetas aisladas: recursos antes del HTML, respaldo del índice previo, 81 huellas correctas y centinelas sintéticos de runtime/datos conservados. No se ejecutó transferencia a Ubuntu desde el agente.

Contraste calculado solo para pares opacos esenciales: texto/fondo 14.00:1, texto secundario/blanco 7.15:1, botón azul/blanco 5.75:1, confirmación/blanco 5.19:1 y estado Fuera 7.47:1. No acredita el contraste de toda composición con transparencia ni una auditoría WCAG completa.

## Superficies de fidelidad

- Tipografía: sistema, jerarquía y tamaños fluidos definidos en fuente; faltan comprobar ajuste de líneas, zoom y legibilidad en pantalla.
- Espaciado: barra izquierda compacta, panel ancho y tarjetas bajo 42rem. En 320px los contadores pueden pasar a una columna para conservar espacio; faltan capturas reales.
- Colores: paleta azul/naranja y fondo claro, paneles translúcidos y respaldo opaco sin `backdrop-filter`. No se han comparado píxeles de navegador con la lámina.
- Activos: nueve iconos oficiales Tabler 3.34.1 locales con licencia MIT y huellas. El hero existente se conserva. La imagen del mockup no se utiliza como fondo ni como interfaz rasterizada.
- Texto: corregidas concordancias y booleanos `false`; roles, cantidades y movimientos provienen de API. Aún se debe confirmar la presentación servida en Ubuntu.

## Diferencias intencionales

La prioridad posterior del usuario es tablet/celular. Se mantienen controles de 48px como mínimo y acciones móviles de 52px, por lo que las trece personas pueden requerir desplazamiento vertical. La misma tabla se adapta a tarjetas sin duplicar controles ni eventos. No se fuerza toda la información dentro de una altura fija. En móvil, la salida de sesión queda en la barra lateral para evitar duplicarla en la cabecera. El fondo es claro uniforme; la translucidez se limita a pocas superficies para contener el coste de composición.

## Bloqueo y comparación

El acceso automático al navegador de esta aplicación fue rechazado anteriormente por la política de acceso a la URL. Esa restricción sigue vigente. No hay comparación visual conjunta de fuente/captura, regiones ampliadas, consola real ni validación de viewport renderizado. No se declara que el diseño coincide exactamente o que pasa el control visual.

Historial: se corrigieron durante la revisión de código el espaciado del menú compacto, la refluencia con texto grande y la selección de navegación al cargar la raíz con sesión existente. Son revisiones de código y pruebas DOM, no iteraciones de QA visual.

## Comprobación manual pendiente

1. Transferir el lote fijo con el script 12 y comprobar su resultado. Recargar la URL 8443 desde la Mac.
2. En modo de dispositivo del navegador, revisar móvil 320/390, tablet 768/1024 en ambas orientaciones y zoom 200 %. La URL de loopback de la Mac no es acceso desde un teléfono físico; ese acceso requeriría revisar red, certificado y orígenes permitidos.
3. Expandir/cerrar menú con toque y teclado; Escape cierra y el foco regresa. Verificar que el contenido de fondo no recibe foco con menú móvil abierto.
4. Lector: trece personas, búsqueda, cero botones de escritura y sin literales `false`. Operador: confirmar/cancelar ingreso y salida; verificar cantidades y bitácora.
5. Guardar capturas de estados equivalentes y revisar consola. Compararlas con la propuesta antes de cerrar este control.

final result: user-approved (manual report; automated comparison remains blocked)

## Aprobación posterior de Alonso, 20/10/2026

«Correcto, aprobación visual correcta, para una versión 0.1.0 está más que bien». Se acepta la interfaz para la presentación y se difieren mejoras. La transferencia corregida y la revisión manual se dan por realizadas según reporte del usuario. No se recibieron nuevas capturas ni medidas por viewport; no se atribuyen resultados automáticos, pruebas físicas o una certificación de accesibilidad. La versión de presentación 0.1.0 no cambia por inferencia el tag de API 0.2.0.

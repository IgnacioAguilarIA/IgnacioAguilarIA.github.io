# AgendaFICH E95 — Seguimiento nutricional integral opcional

**E95 amplía Alimentación sin cambiar la vista habitual de calorías, proteínas, carbohidratos y grasas.** La nueva herramienta es opt-in por cuenta: cada usuario decide si quiere mostrarla y el valor inicial es `false`.

## Qué incorpora

- Una opción **«Configurar nutrición integral»** dentro de **Más herramientas** de Alimentación.
- Preferencia guardada por `user_id` en `nutrition_preferences.show_extended_nutrition`, protegida por las políticas RLS existentes.
- Panel opcional con fibra, azúcares, grasas saturadas, sodio, calcio, hierro y potasio.
- Comparación de valores planificados y consumidos para el día actual y resumen histórico de los últimos siete días.
- Datos por 100 g normalizados: fibra, azúcares y grasas saturadas en gramos; sodio, calcio, hierro y potasio en miligramos.
- Integración con Open Food Facts, catálogo propio, alimentos personalizados, sustituciones, comidas planificadas, consumos adicionales y recetas.
- Nutrientes adicionales guardados en snapshots para que una edición posterior del catálogo no reescriba el historial.
- Campos opcionales al crear/editar alimentos propios. Se completan solo si la etiqueta o fuente informa el nutriente.
- Compatibilidad con respaldos de datos de alimentos y snapshots de recetas.

## Comportamiento por defecto

La herramienta está **desactivada y oculta por defecto para todas las cuentas**. Para activarla, abrir **Alimentación → Más herramientas → Otras herramientas → Configurar nutrición integral** y marcar la opción. Para ocultarla nuevamente, usar **Preferencias** dentro del panel o volver al botón de configuración. La elección de una cuenta no cambia la de otra ni el resumen habitual de macros.

Los valores ausentes se muestran como **«Sin dato»**; cuando hay información solo para algunos alimentos, se muestra un valor parcial junto con su cobertura. Un cero solo se presenta cuando la fuente confirma cero. No se crean objetivos nutricionales ni recomendaciones médicas.

## Instalación de E95

1. En Supabase, ejecutar `sql/53-nutrition-integral-preferences-and-data-e95.sql` una sola vez. Requiere las migraciones previas 01, 06 y 07 de Alimentación.
2. Ejecutar `sql/54-nutrition-integral-postcheck-e95.sql` y confirmar que todos los controles resulten `PASS`.
3. Subir el parche incremental E94.1 → E95 conservando las rutas de `index.html`, `css/`, `js/`, `sql/` y `tests/`.
4. Publicar y recargar el sitio con `Ctrl + Shift + R`. En una instalación con service worker, el nuevo identificador E95 renueva la caché.

No ejecutar los SQL 53/54 como archivos separados sin leer su precondición. SQL54 es solo lectura y no cambia datos.

## Alcance protegido

Los cambios de aplicación se limitan a Alimentación, la carga de sus recursos y la caché. No se modificaron archivos de Entrenamiento, autenticación, controlador compartido, Agenda ni Calendario. La preferencia individual reutiliza `nutrition_preferences` y sus políticas RLS; no se agregan tablas nuevas.

## Validación local

- `node --test tests/*.test.cjs`
- `for f in js/*.js; do node --check "$f" || exit 1; done`
- `node --check sw.js`
- `python tests/test_e87_3_sql_static.py`
- `sha256sum -c E95-PROTEGIDOS.sha256`
- `sha256sum -c E95-INTEGRIDAD.sha256`

Consultá `E95-VALIDACION.txt` para los resultados exactos. Las pruebas automatizadas locales no sustituyen la ejecución de SQL53/54 ni una comprobación real en la cuenta Supabase de producción.

## E95.1 — Enriquecimiento seguro de alimentos y comidas existentes

E95.1 agrega dos herramientas SQL de mantenimiento de datos; no requiere publicar JavaScript/CSS/HTML nuevos.

1. Después de haber instalado E95 y confirmado SQL54, ejecutá `sql/55-backfill-existing-extended-nutrients-e95-1.sql` una sola vez en Supabase SQL Editor. La operación es transaccional e idempotente. Completa `fiber_g` desde el `fiber_per_100g` ya guardado; propaga cualquier otro nutriente que ya exista en `extended_nutrients` mediante `catalog_id` / `user_food_id` exactos; enriquece ingredientes de recetas y del plan semanal; y calcula valores de receta únicamente cuando todos los ingredientes tienen el dato y un peso fiable.
2. SQL55 trabaja sobre filas de todas las cuentas, pero los alimentos propios y los ingredientes de usuario se enlazan siempre con el mismo `user_id`. No copia datos entre cuentas. No modifica macros tradicionales, cantidades, unidades, metas, inventario ni el historial de consumo ya cerrado.
3. Después, copiá el User UID de una cuenta en `sql/56-export-meal-foods-missing-nutrients-e95-1.sql` y ejecutá la consulta. Es de solo lectura y devuelve los alimentos de comidas, planificación semanal, recetas e historial que todavía tienen nutrientes ampliados faltantes. Repetila por separado para cada cuenta que quieras revisar.
4. Exportá el resultado de SQL56 a CSV y compartilo para identificar qué alimentos concretos pueden completarse desde una fuente fiable. No se deben rellenar valores ausentes con estimaciones por similitud de nombre.

SQL55 no modifica `nutrition_consumption_history`: los snapshots históricos permanecen intactos. SQL56 los incluye solo en el informe de revisión. Esta separación evita cambiar retroactivamente la información guardada de consumos anteriores.

No es necesario subir un nuevo frontend a GitHub para ejecutar este enriquecimiento. Guardá los dos SQL en el repositorio si querés mantener la documentación del proyecto junto al código.

## E95.1 — Enriquecimiento de datos ya cargados

E95.1 no requiere publicar nuevos archivos de frontend. Ejecutá `sql/55-backfill-existing-extended-nutrients-e95-1.sql` después de E95/SQL54 para copiar la fibra ya existente y los nutrientes adicionales previamente almacenados en las fichas enlazadas por IDs exactos. El backfill es transaccional, idempotente y mantiene el aislamiento por `user_id`. Enriquece comidas, alimentos personales, recetas y snapshots de planificación semanal; calcula valores de receta únicamente cuando todos los ingredientes tienen datos completos y pesos fiables.

Después ejecutá `sql/56-export-meal-foods-missing-nutrients-e95-1.sql` sustituyendo el UUID de ejemplo por el UID de una cuenta. La consulta es solo lectura y permite exportar los alimentos que aún carecen de nutrientes ampliados, incluyendo snapshots históricos sin modificarlos. Los CSV locales de catálogo aportan macros y fibra, pero no todos los seis nutrientes adicionales. No se rellenan datos ausentes por similitud o estimación. Instrucciones: `INSTALACION_E95_1_DATOS.txt`.

## E95.2.2 — Sincronización del estado de consumo entre dispositivos

E95.2.2 corrige una diferencia entre el resumen de macros y los botones «Consumir». El resumen ya consultaba el historial remoto, pero los botones reutilizaban una caché independiente por comida. Ahora, tras una carga correcta de las comidas de la jornada, el módulo invalida las cachés correspondientes y vuelve a leer los estados de `nutrition_meal_items` desde Supabase. Los cambios pendientes locales conservan prioridad hasta confirmación; respuestas fallidas o de otra cuenta no invalidan datos válidos. Se agregaron versiones de lectura para descartar respuestas asíncronas obsoletas.

No requiere SQL ni cambios de datos. Para publicar, reemplazá `index.html`, `js/54-nutrition-consumption.js` y `sw.js` respetando las rutas. Después de publicar, recargá la página para que se renueve el Service Worker. La prueba manual entre dispositivos está descrita en `E95.2.2-INSTALACION-GITHUB.txt`.

# AgendaFICH E87.6 — Etapa 3: rediseño visual del panel principal de Alimentación

Esta entrega continúa desde E87.5, que fue probada manualmente por el usuario. Agrega una capa CSS visual aislada para jerarquía de cabecera, resumen diario, selector semanal, desplazamiento horizontal de tipos de comida y tarjetas. No modifica lógica, persistencia, Supabase ni Entrenamiento.

## E87.6 — Rediseño visual del panel diario
- `css/163-nutrition-dashboard-redesign-e87-6.css`: capa visual limitada a `#nutritionPanel`, con estilos responsive para temas claro/oscuro, accesibilidad y controles táctiles.
- `tests/nutrition-dashboard-redesign-e87-6.test.cjs`: controles estáticos de aislamiento, contrato y compatibilidad con E87.5.
- `tests/e87_6_dashboard_redesign_browser_audit.py`: auditoría de navegador en ocho anchos y dos temas, con datos sintéticos.
- `E87.6-VALIDACION.txt`: alcance y resultados de las pruebas.

No se cambian módulos JavaScript, HTML funcional existente, datos, cálculos, SQL ni Supabase. Los 278 archivos protegidos mantienen sus hashes.

## E87.5 — Panel principal compacto

Esta entrega continúa desde E87.4, que ya fue probada por el usuario. El objetivo es reducir el espacio inicial de Alimentación manteniendo las funciones existentes y dejando Entrenamiento fuera del alcance.

## E87.5 — Panel principal compacto
- `js/100-nutrition-dashboard-compact-e87-5.js`: aplica el estado inicial plegado de «Más herramientas» y de los detalles completos de las comidas; conserva el modo explícito «Completa», los cambios manuales y las preferencias por cuenta.
- `css/162-nutrition-dashboard-compact-e87-5.css`: oculta realmente el contenido de los desplegables cerrados para que no reserve espacio; todos los selectores quedan limitados a `#nutritionPanel`.
- `tests/nutrition-dashboard-compact-e87-5.test.cjs`: prueba los contratos de carga, preferencias, alcance visual y hashes de los módulos compartidos.
- `E87.5-VALIDACION.txt`: registra cambios, verificaciones y limitaciones.

Los módulos existentes E13/E15/E18 se mantienen byte por byte iguales a E87.4. No se alteran los datos nutricionales, persistencia, Supabase, SQL ni Entrenamiento. Para ejecutar las pruebas nuevas y existentes: `node --test tests/*.test.cjs`.

## Historial y contexto E87.3/E87.4


E87.3 continúa la auditoría E87 a partir del CSV SQL46. Se prepara una revocación transaccional limitada a las ACL predeterminadas del rol creador `postgres` en el esquema `public`; `supabase_admin` se deja sin modificar por tratarse de un rol administrador gestionado y no estar disponible para la sesión actual.

## Archivos nuevos
- `sql/47-harden-postgres-default-privileges-e87.sql`: cambio transaccional con preflight y postcheck. Revoca permisos por defecto de `anon` en tablas/secuencias futuras; retira privilegios especiales de `authenticated` en tablas futuras y en las cuatro tablas compartidas actuales, conservando CRUD y permisos de secuencias autenticadas.
- `sql/48-postcheck-default-privileges-e87-readonly.sql`: postcheck de ACL predeterminadas, tablas compartidas y acceso al esquema.
- `docs/E87.3-ORDEN-DE-EJECUCION.md`: instrucciones paso a paso.
- `tests/MANUAL-E87.3-DOS-CUENTAS-Y-CAMBIO-DE-SESION.md`: pruebas runtime necesarias.

## Estado
No se ejecutó SQL47 contra Supabase. Ejecutar en staging, exportar SQL48 y completar la prueba de dos cuentas antes de cerrar E87 y pasar a E88.

## E87.4 — primer pulido visual de Alimentación
Se agrega una capa CSS aislada para separar título/descripción y mejorar las pestañas Recientes/Favoritos del acceso rápido. No cambia lógica JavaScript, datos, SQL ni Entrenamiento. La auditoría de navegador se ejecuta con `python tests/e87_4_quick_access_browser_audit.py`; la suite Node incluye cinco pruebas de contrato y protección.

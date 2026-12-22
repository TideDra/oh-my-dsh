<p align="center">
  <img src="assets/branding/dsh-banner-en.webp" alt="DSH Archive Manager" width="100%">
</p>

<div align="center">

  # DSH Archive Manager

  **Gestión segura de sesiones archivadas en DeepSeek Harness**

  [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

  [Historial de cambios](CHANGELOG.md) · [Apache-2.0](LICENSE)

  [![Licencia: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
  [![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/MichengAI/dsh-archive-manager)
  [![Compatible con DSH hasta 0.2.3-alpha.4](https://img.shields.io/badge/DSH-up%20to%200.2.3--alpha.4-2563eb.svg)](#instalación)
</div>

> **oh-my-dsh** · `@local/dsh-archive-manager` · Fork of [MichengAI/dsh-archive-manager v1.6.0](https://github.com/MichengAI/dsh-archive-manager/tree/c19d51dd420ab7a69b07ad0119cbc731aa6f0614) · [Apache-2.0](LICENSE)

## Resumen de características

Guarde conversaciones inactivas y recupérelas cuando las necesite, manteniendo limpia su lista diaria de tareas.

- **Doble acceso y vista amplia**: Gestione sesiones desde **Configuración → Sesiones archivadas** o active el icono en la barra lateral principal para abrir un panel centrado en el área de trabajo.
- **Archivado y restauración**: Archive conversaciones individuales, espacios de trabajo completos o lotes entre proyectos, y restaure o abra sesiones directamente.
- **Búsqueda de texto completo y vista previa rápida**: Busque simultáneamente en títulos e historial de mensajes, combine filtros de proyecto, favoritos y rango de fechas con ordenación flexible, y previsualice el contexto en Markdown o texto resaltado sin restaurar.
- **Favoritos y limpieza de inactivos**: Marque chats importantes con estrella y filtre por **Solo favoritos**; previsualice y archive sesiones inactivas según días sin actividad protegiendo automáticamente tareas en curso, interacciones pendientes y favoritos, con deshacer inmediato del lote.
- **Acciones en la barra lateral y traslado entre espacios**: Haga clic derecho sobre filas de espacio de trabajo o sesión en la barra lateral para marcar como favorito, archivar, mover sesiones estándar a otro espacio de trabajo o copiar/abrir la carpeta del proyecto.
- **Limpieza de subagentes huérfanos y eliminación definitiva**: Detecte y elimine subagentes residuales cuya sesión principal fue borrada externamente, y purgue de forma permanente sesiones y registros tras confirmar.
- **Multilingüe y compatible con proxy inverso**: Compatible con los 8 idiomas integrados de DeepSeek Harness, sigue los temas claro/oscuro del sistema y funciona tras proxies inversos con prefijo de ruta.

## Capturas de pantalla

### 1. Panel de gestión de archivos

Busque, marque como favorito, previsualice, restaure y limpie en **Configuración → Sesiones archivadas → Archivados**:

![Archivados: filtros compartidos, favoritos y filas compactas](assets/screenshots/archived-sessions.webp)

Cambie a **No archivados** para previsualizar la limpieza de sesiones inactivas o archivar por proyecto:

![No archivados: limpieza inteligente y archivado por proyecto](assets/screenshots/unarchived-sessions.webp)

### 2. Panel principal del espacio de trabajo (acceso en barra lateral)

Con el acceso en la barra lateral activado, haga clic en el icono de navegación izquierdo para abrir la vista completa:

![Panel principal: acceso directo desde la barra lateral](assets/screenshots/main-view-panel.webp)

### 3. Menús contextuales de la barra lateral y traslado entre espacios

Haga clic derecho sobre cualquier fila de espacio de trabajo o sesión en la barra lateral para acceder a acciones rápidas y mover sesiones:

| Acciones de espacio de trabajo (Copiar/Abrir carpeta) | Mover sesión a otro espacio |
| :---: | :---: |
| <img src="assets/screenshots/workspace-context-menu.webp" alt="Menú de acciones de espacio de trabajo" width="100%"> | <img src="assets/screenshots/session-move-menu.webp" alt="Menú mover sesión" width="100%"> |

## Instalación

Ejecuta los comandos en la raíz de oh-my-dsh. Si el paquete original está instalado, elimínalo primero. Ambas versiones registran la misma entrada de DSH.

```sh
dsh plugin --profile web remove @michengai/dsh-archive-manager
dsh plugin --profile web add "$PWD/plugins/dsh-archive-manager"
```

## Configuración del complemento

Abra **Barra lateral → Plugins → `Archive Manager`** para ajustar:

- **Ubicación del acceso (`entryLocation`)**
  - **Ambos (`both`)**: Muestra el icono en la barra lateral izquierda y mantiene **Configuración → Sesiones archivadas**.
  - **Solo barra lateral (`sidebar`)**: Muestra el icono solo en la barra lateral izquierda y oculta la entrada en Configuración.
  - **Solo ajustes (`settings`)** (Predeterminado): Mantiene el acceso únicamente en **Configuración → Sesiones archivadas**.
- **Estrella de favoritos en barra lateral (`sidebarFavoriteStar`)**
  - **Mostrar todo (`all`)** (Predeterminado): Muestra la estrella en las filas de sesión al pasar el cursor o cuando son favoritas.
  - **Solo favoritos (`favorites`)**: Muestra la estrella fija solo en sesiones favoritas; oculta la estrella al pasar el cursor en las demás.
  - **Ocultar todo (`none`)**: Oculta las estrellas en la barra lateral (puede seguir marcando favoritos desde el menú contextual y filtrando con **Solo favoritos**).

## Guía de uso

| Acción | Cómo hacerlo |
| --- | --- |
| **Archivar sesiones** | Elija **Archivar sesión** en el menú contextual de la barra lateral, o seleccione sesiones en **No archivados** para archivar en lote |
| **Archivar espacio / grupo** | Elija **Archivar espacio de trabajo** en el menú del espacio, o use el menú **…** de un grupo en **No archivados** (ignora los filtros de búsqueda) |
| **Buscar y filtrar** | La búsqueda cubre títulos y mensajes; combine **Solo favoritos**, ordenación, proyecto y rango de fechas (el calendario incluye preajustes y navegación por teclado) |
| **Vista previa rápida** | Haga clic en un fragmento coincidente o en **Más acciones → Vista previa rápida** para revisar el contexto sin restaurar |
| **Ver o restaurar chats** | Haga clic en el título para leer y seguir conversando mientras permanece archivada; pulse restaurar o **Más acciones → Restaurar y abrir** para desarchivar |
| **Marcar como favorito** | Haga clic en la estrella de la fila o use el menú contextual de la barra lateral, y filtre con **Solo favoritos** |
| **Limpiar chats inactivos** | En **No archivados**, indique los días de inactividad (1–36.500), previsualice candidatos y confirme; use **Deshacer este archivado** antes de cerrar o recargar |
| **Mover entre espacios** | Haga clic derecho en una sesión estándar de la barra lateral y elija **Mover a espacio de trabajo** |
| **Limpiar subagentes huérfanos** | Cuando se detecten subagentes de sesiones principales borradas externamente, pulse limpiar en el panel organizador para liberar espacio |
| **Reconstruir caché de lista** | Si faltan entradas de caché oficial, aparecerá la tarjeta para reconstruir la caché leyendo los registros en modo solo lectura y restaurar títulos |
| **Eliminación definitiva** | Seleccione sesiones y pulse **Eliminar** (o use el menú contextual) para borrar registros y cachés tras confirmar |
| **Copiar ID de sesión** | Seleccione **Copiar ID de sesión** en el menú **Más acciones** |

### Notas

- **Favoritos y protección de inactivos**: Los favoritos se guardan en el host y persisten tras archivar o restaurar. La limpieza de inactivos excluye automáticamente favoritos, la sesión abierta, sesiones en ejecución e interacciones pendientes; los favoritos aún pueden archivarse manualmente. No existe archivado automático en segundo plano.
- **Alcance de búsqueda**: La búsqueda de texto incluye mensajes de usuario y asistente, excluyendo salidas de herramientas, adjuntos, razonamiento y mensajes del sistema. No hay índice persistente de texto completo; en historiales extensos conviene filtrar primero por proyecto, fecha o favoritos.
- **Complemento de contenido para la búsqueda en barra lateral**: La búsqueda integrada usa coincidencia de frases por palabra completa sin segmentación CJK ni subcadenas internas. Cuando esté activo el plugin y los resultados oficiales no completen una página (o la indexación esté deshabilitada), complementará los resultados buscando coincidencias literales en hasta las 200 sesiones estándar no archivadas más recientes (excluyendo sesiones en blanco, subagentes y laterales) dentro de un breve límite de tiempo; historiales más antiguos fuera de ese rango pueden no examinarse. Conserva el aviso para acotar la búsqueda si supera la página y vuelve silenciosamente al resultado oficial ante errores.
- **Operaciones por lotes y deshacer**: El archivado, restauración y eliminación en lote continúan ante fallos individuales y permiten reintentar solo los elementos fallidos. **Deshacer este archivado** solo está disponible mientras la página de gestión permanezca abierta. La eliminación definitiva es irreversible.

## Preguntas frecuentes

### ¿Por qué no aparece el acceso tras instalar?

Reinicie DSH Web, fuerce la recarga del navegador (`Ctrl+Shift+R`) y confirme que instaló en el perfil activo. Si sigue sin aparecer, ejecute el comando siguiente para comprobar que `ui-workspace-archive-manager` esté activo y que el archivo `cordis.patch.yml` del perfil no esté deshabilitando `workspace`, `session-projection-cache` o `ui-workspace`:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

dsh --profile web --dump-config
```

### ¿En qué se diferencia archivar de eliminar permanentemente?

Archivar guarda la conversación para poder restaurarla cuando quiera. **La eliminación definitiva no se puede deshacer** y borra registros, cachés y adjuntos de la sesión (nunca borra su directorio de proyecto). Siempre requiere confirmación.

## Instalación desde el código fuente

```sh
cd plugins/dsh-archive-manager
pnpm install --frozen-lockfile
pnpm test
```

## Licencia

Distribuido bajo la [Licencia Apache 2.0](LICENSE).

[TideDra/dsh-fork-to-workspace](https://github.com/TideDra/dsh-fork-to-workspace) · [MIT](LICENSE.fork-to-workspace)

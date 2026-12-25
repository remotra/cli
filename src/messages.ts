// The terminal lines, by key, in the three languages of the product, chosen by the system language.
export const LOCALES = ["en", "pt-BR", "es-419"] as const;
export type Locale = (typeof LOCALES)[number];

export const MESSAGES = {
  node_too_old: {
    "pt-BR":
      "Este Remotra CLI precisa do Node {minimum} ou mais novo, e esta máquina tem o {current}. Peça ao agente para atualizar o Node.",
    en: "This Remotra CLI needs Node {minimum} or newer, and this machine has {current}. Ask the agent to update Node.",
    "es-419":
      "Este Remotra CLI necesita Node {minimum} o más reciente, y esta máquina tiene {current}. Pídele al agente que actualice Node.",
  },
  init_no_manifest: {
    "pt-BR": "Esta pasta não tem remotra.json. Peça ao agente para iniciar o projeto.",
    en: "This folder has no remotra.json. Ask the agent to start the project.",
    "es-419": "Esta carpeta no tiene remotra.json. Pídele al agente que inicie el proyecto.",
  },
  sync_unauthorized: {
    "pt-BR": "Este CLI ainda não foi autorizado. Rode remotra login.",
    en: "This CLI is not authorized yet. Run remotra login.",
    "es-419": "Este CLI todavía no está autorizado. Ejecuta remotra login.",
  },
  sync_offline: {
    "pt-BR": "Sem conexão. Os fatos ficaram guardados e vão no próximo remotra sync.",
    en: "No connection. The facts were kept and will go with the next remotra sync.",
    "es-419":
      "Sin conexión. Los hechos quedaron guardados y se enviarán en el próximo remotra sync.",
  },
  cli_outdated: {
    "pt-BR":
      "Este CLI está desatualizado: a versão mínima é {minimum}. Peça ao agente para atualizar o Remotra CLI e rodar remotra sync de novo.",
    en: "This CLI is out of date: the minimum version is {minimum}. Ask the agent to update the Remotra CLI and run remotra sync again.",
    "es-419":
      "Este CLI está desactualizado: la versión mínima es {minimum}. Pídele al agente que actualice el Remotra CLI y vuelva a ejecutar remotra sync.",
  },
  project_paused: {
    "pt-BR":
      "Este projeto está pausado e não recebe o método. Os fatos não foram enviados. Para continuar, ative o projeto no console: {link}.",
    en: "This project is paused and does not receive the method. The facts were not sent. To continue, activate the project in the console: {link}.",
    "es-419":
      "Este proyecto está en pausa y no recibe el método. Los hechos no se enviaron. Para continuar, activa el proyecto en la consola: {link}.",
  },
  project_archived: {
    "pt-BR":
      "Este projeto está arquivado. Os fatos não foram enviados. Para continuar, restaure o projeto no console: {link}.",
    en: "This project is archived. The facts were not sent. To continue, restore the project in the console: {link}.",
    "es-419":
      "Este proyecto está archivado. Los hechos no se enviaron. Para continuar, restaura el proyecto en la consola: {link}.",
  },
  project_deletion_pending: {
    "pt-BR":
      "Este projeto está marcado para exclusão em {date}. Os fatos não foram enviados. Para mantê-lo, restaure o projeto no console antes dessa data: {link}.",
    en: "This project is scheduled for deletion on {date}. The facts were not sent. To keep it, restore the project in the console before that date: {link}.",
    "es-419":
      "Este proyecto está programado para eliminarse el {date}. Los hechos no se enviaron. Para conservarlo, restaura el proyecto en la consola antes de esa fecha: {link}.",
  },
  cli_update: {
    "pt-BR": "Há uma versão nova do Remotra CLI, a {version}. Peça ao agente para atualizá-lo.",
    en: "There is a new version of the Remotra CLI, {version}. Ask the agent to update it.",
    "es-419":
      "Hay una versión nueva del Remotra CLI, la {version}. Pídele al agente que lo actualice.",
  },
  version: {
    "pt-BR": "Remotra CLI {version}",
    en: "Remotra CLI {version}",
    "es-419": "Remotra CLI {version}",
  },
  checkout_copied: {
    "pt-BR":
      "Esta pasta é uma cópia de outra cópia de trabalho do projeto: ela ganhou uma identidade própria, e os fatos dela recomeçam do zero. A original não mudou.",
    en: "This folder is a copy of another working copy of the project: it got its own identity, and its facts start over. The original did not change.",
    "es-419":
      "Esta carpeta es una copia de otra copia de trabajo del proyecto: recibió una identidad propia, y sus hechos empiezan de cero. La original no cambió.",
  },
  checkout_shared: {
    "pt-BR":
      "Esta pasta e {other} tinham a mesma identidade no Remotra. Esta ganhou uma própria, e os fatos dela recomeçam do zero. A outra não mudou.",
    en: "This folder and {other} had the same identity in Remotra. This one got its own, and its facts start over. The other did not change.",
    "es-419":
      "Esta carpeta y {other} tenían la misma identidad en Remotra. Esta obtuvo una propia, y sus hechos comienzan de cero. La otra no cambió.",
  },
  checkout_origin_unreadable: {
    "pt-BR":
      "Não foi possível ler a pasta de onde esta cópia de trabalho veio. Nada foi gravado. Peça ao agente para conferir as permissões da pasta original.",
    en: "Could not read the folder this working copy came from. Nothing was written. Ask the agent to check the permissions of the original folder.",
    "es-419":
      "No se pudo leer la carpeta de donde vino esta copia de trabajo. No se guardó nada. Pídele al agente que revise los permisos de la carpeta original.",
  },
  sync_retry_later: {
    "pt-BR":
      "O Remotra não respondeu agora. Os fatos ficaram guardados e o CLI continua autorizado. Rode remotra sync de novo daqui a pouco.",
    en: "Remotra did not respond right now. The facts were kept and the CLI is still authorized. Run remotra sync again in a moment.",
    "es-419":
      "Remotra no respondió ahora. Los hechos quedaron guardados y el CLI sigue autorizado. Vuelve a ejecutar remotra sync en un momento.",
  },
  login_unsafe_address: {
    "pt-BR":
      "O endereço de autorização não é do Remotra, e o CLI não o abriu. Confira o código {code} em {url_origin} pelo navegador.",
    en: "The authorization address is not Remotra's, and the CLI did not open it. Check the code {code} at {url_origin} in your browser.",
    "es-419":
      "La dirección de autorización no es de Remotra, y el CLI no la abrió. Revisa el código {code} en {url_origin} en tu navegador.",
  },
  sync_disconnected: {
    "pt-BR": "Este CLI foi desconectado da conta. Rode remotra login.",
    en: "This CLI was disconnected from the account. Run remotra login.",
    "es-419": "Este CLI se desconectó de la cuenta. Ejecuta remotra login.",
  },
  // The CLI running from outside a verified install: a `remotra` from PATH, a global install, a
  // copied file; the agent installs it by the AGENTS.md steps and runs it by the full path.
  cli_install_unverified: {
    "pt-BR":
      "Este Remotra CLI não roda de uma instalação conferida ({path}). Nada foi feito. Peça ao agente para instalar o CLI com a versão e o resumo que o init deu e rodá-lo pelo caminho completo da pasta da instalação.",
    en: "This Remotra CLI is not running from a verified install ({path}). Nothing was done. Ask the agent to install the CLI with the version and integrity that init gave and to run it by the full path of the install folder.",
    "es-419":
      "Este Remotra CLI no se ejecuta desde una instalación verificada ({path}). No se hizo nada. Pídele al agente que instale el CLI con la versión y el resumen que dio init y que lo ejecute por la ruta completa de la carpeta de instalación.",
  },
  login_no_browser: {
    "pt-BR": "Sem navegador aqui. Abra {url} no seu navegador e confira o código.",
    en: "No browser here. Open {url} in your browser and check the code.",
    "es-419": "No hay navegador aquí. Abre {url} en tu navegador y revisa el código.",
  },
  login_done: {
    "pt-BR": "Conectado como {email}.",
    en: "Connected as {email}.",
    "es-419": "Conectado como {email}.",
  },
  login_done_file: {
    "pt-BR": "Conectado como {email}. A autorização ficou em {path}, que só o seu usuário lê.",
    en: "Connected as {email}. The authorization was saved in {path}, which only your user can read.",
    "es-419":
      "Conectado como {email}. La autorización quedó en {path}, que solo tu usuario puede leer.",
  },
  // The save is tried before the browser opens, so the person never authorizes something that would be lost.
  login_cannot_save: {
    "pt-BR":
      "O Remotra CLI não consegue gravar a autorização nesta máquina, em {path}, e por isso não abriu o navegador. Peça ao agente para rodar remotra login fora do sandbox dele; se não houver sandbox, para conferir a permissão dessa pasta.",
    en: "The Remotra CLI cannot save the authorization on this machine, in {path}, so it did not open the browser. Ask the agent to run remotra login outside its sandbox; if there is no sandbox, to check the permission of that folder.",
    "es-419":
      "El Remotra CLI no puede guardar la autorización en esta máquina, en {path}, y por eso no abrió el navegador. Pídele al agente que ejecute remotra login fuera de su sandbox; si no hay sandbox, que revise el permiso de esa carpeta.",
  },
  login_not_saved: {
    "pt-BR":
      "Você autorizou, mas esta máquina recusou a gravação em {path}, e nada ficou guardado. Peça ao agente para conferir a permissão dessa pasta e rodar remotra login de novo.",
    en: "You authorized it, but this machine refused to save it in {path}, and nothing was kept. Ask the agent to check the permission of that folder and run remotra login again.",
    "es-419":
      "Autorizaste, pero esta máquina no permitió guardarlo en {path}, y no quedó nada guardado. Pídele al agente que revise el permiso de esa carpeta y vuelva a ejecutar remotra login.",
  },
  // The renewal spends the saved authorization, so the save is tried before it, and nothing is lost.
  renew_cannot_save: {
    "pt-BR":
      "O Remotra CLI precisa renovar a autorização e não consegue gravá-la nesta máquina. Por isso não a renovou, e o login guardado continua como estava. Peça ao agente para rodar remotra sync de novo fora do sandbox dele; se não houver sandbox, para rodar remotra login.",
    en: "The Remotra CLI needs to renew the authorization and cannot save it on this machine. So it did not renew it, and the saved login stays as it was. Ask the agent to run remotra sync again outside its sandbox; if there is no sandbox, to run remotra login.",
    "es-419":
      "El Remotra CLI necesita renovar la autorización y no puede guardarla en esta máquina. Por eso no la renovó, y el login guardado sigue como estaba. Pídele al agente que ejecute remotra sync de nuevo fuera de su sandbox; si no hay sandbox, que ejecute remotra login.",
  },
  renew_not_saved: {
    "pt-BR":
      "O Remotra CLI renovou a autorização, mas esta máquina não deixou gravá-la, e a guardada já não vale. Peça ao agente para rodar remotra login fora do sandbox dele.",
    en: "The Remotra CLI renewed the authorization, but this machine did not let it be saved, and the saved one is no longer valid. Ask the agent to run remotra login outside its sandbox.",
    "es-419":
      "El Remotra CLI renovó la autorización, pero esta máquina no permitió guardarla, y la guardada ya no vale. Pídele al agente que ejecute remotra login fuera de su sandbox.",
  },
  login_failed: {
    "pt-BR": "A autorização não foi concluída. Para conectar, rode remotra login de novo.",
    en: "The authorization was not completed. To connect, run remotra login again.",
    "es-419": "La autorización no se completó. Para conectar, vuelve a ejecutar remotra login.",
  },
  // The code shown in the terminal when the browser opens (the same code as on the page), and login without a network.
  // The checked link always goes along: the system command can start with no page opening, under an agent's sandbox.
  login_check_code: {
    "pt-BR":
      "Abrimos o navegador. Confira se a página mostra o código {code}. Se ela não abriu, abra {url} no seu navegador.",
    en: "We opened your browser. Check that the page shows the code {code}. If it did not open, open {url} in your browser.",
    "es-419":
      "Abrimos el navegador. Revisa que la página muestre el código {code}. Si no se abrió, abre {url} en tu navegador.",
  },
  // For the agent: it says the code to the person before the browser opens.
  login_say_code: {
    "pt-BR":
      "Código da autorização: {code}. O navegador ainda não abriu.\nAgente, faça nesta ordem:\n1. Diga à pessoa, numa mensagem sua, e não só nesta saída: «O código do Remotra é {code}. Vou abrir uma página no seu navegador. Autorize só se ela mostrar este mesmo código.»\n2. Depois rode: remotra login --open {code}\nQuem confere o código é a pessoa, na página: não confira por ela nem diga que ele já foi conferido.",
    en: 'Authorization code: {code}. The browser has not opened yet.\nAgent, do this in order:\n1. Tell the person, in a message of your own and not only in this output: "The Remotra code is {code}. I will open a page in your browser. Authorize only if it shows this same code."\n2. Then run: remotra login --open {code}\nThe person checks the code, on the page: do not check it for them, and do not say it was checked.',
    "es-419":
      "Código de autorización: {code}. El navegador todavía no se abrió.\nAgente, haz esto en orden:\n1. Dile a la persona, en un mensaje tuyo y no solo en esta salida: «El código de Remotra es {code}. Voy a abrir una página en tu navegador. Autoriza solo si muestra este mismo código.»\n2. Después ejecuta: remotra login --open {code}\nQuien revisa el código es la persona, en la página: no lo revises por ella ni digas que ya fue revisado.",
  },
  login_not_waiting: {
    "pt-BR":
      "Este código não é o da autorização que está à espera nesta máquina. Rode remotra login de novo.",
    en: "This code is not the one waiting for authorization on this machine. Run remotra login again.",
    "es-419":
      "Este código no es el de la autorización que está en espera en esta máquina. Vuelve a ejecutar remotra login.",
  },
  login_offline: {
    "pt-BR": "Sem conexão. Rode remotra login de novo quando houver rede.",
    en: "No connection. Run remotra login again when you are online.",
    "es-419": "Sin conexión. Vuelve a ejecutar remotra login cuando tengas red.",
  },
  // The user's configuration folder is inside the project folder, where the token cannot be stored.
  config_inside_project: {
    "pt-BR":
      "A pasta de configuração do usuário fica dentro desta pasta do projeto, e a autorização não pode ficar no projeto. Peça ao agente para apontar HOME ou XDG_CONFIG_HOME para fora dela.",
    en: "The user configuration folder is inside this project folder, and the authorization cannot be kept in the project. Ask the agent to point HOME or XDG_CONFIG_HOME outside it.",
    "es-419":
      "La carpeta de configuración del usuario está dentro de esta carpeta del proyecto, y la autorización no puede quedar en el proyecto. Pídele al agente que apunte HOME o XDG_CONFIG_HOME fuera de ella.",
  },
  init_done: {
    "pt-BR": "Cópia de trabalho iniciada.",
    en: "Working copy started.",
    "es-419": "Copia de trabajo iniciada.",
  },
  init_unchanged: {
    "pt-BR": "Esta cópia de trabalho já estava iniciada; nada mudou.",
    en: "This working copy was already started; nothing changed.",
    "es-419": "Esta copia de trabajo ya estaba iniciada; nada cambió.",
  },
  sync_not_initialized: {
    "pt-BR":
      "Esta cópia de trabalho ainda não foi iniciada. Peça ao agente para rodar remotra init.",
    en: "This working copy has not been started yet. Ask the agent to run remotra init.",
    "es-419":
      "Esta copia de trabajo todavía no se inició. Pídele al agente que ejecute remotra init.",
  },
  sync_other_account: {
    "pt-BR":
      "Este CLI está conectado como {email}, e este projeto não é dessa conta. Rode remotra login com a conta do projeto.",
    en: "This CLI is logged in as {email}, and this project is not in that account. Run remotra login with the project's account.",
    "es-419":
      "Este CLI está conectado como {email}, y este proyecto no es de esa cuenta. Ejecuta remotra login con la cuenta del proyecto.",
  },
  // The project's API: `api_origin` in remotra.json
  api_origin_login_mismatch: {
    "pt-BR":
      "O último login deste CLI foi em {stored}, e este projeto usa a API {project}. Nada foi enviado. Rode remotra login nesta pasta, sem REMOTRA_API_URL, para entrar na API do projeto.",
    en: "This CLI last logged in at {stored}, and this project uses the API {project}. Nothing was sent. Run remotra login in this folder, without REMOTRA_API_URL, to log in to the project's API.",
    "es-419":
      "El último login de este CLI fue en {stored}, y este proyecto usa la API {project}. No se envió nada. Ejecuta remotra login en esta carpeta, sin REMOTRA_API_URL, para entrar en la API del proyecto.",
  },
  api_origin_variable_mismatch: {
    "pt-BR":
      "REMOTRA_API_URL aponta para {variable}, e este projeto usa a API {project}. Nada foi enviado. Rode o comando sem a variável (unset REMOTRA_API_URL).",
    en: "REMOTRA_API_URL points to {variable}, and this project uses the API {project}. Nothing was sent. Run the command without the variable (unset REMOTRA_API_URL).",
    "es-419":
      "REMOTRA_API_URL apunta a {variable}, y este proyecto usa la API {project}. No se envió nada. Ejecuta el comando sin la variable (unset REMOTRA_API_URL).",
  },
  api_origin_invalid: {
    "pt-BR":
      "O remotra.json deste projeto dá a API {value}, que não é uma API do Remotra. Nada foi enviado. Peça ao agente para rodar o init do Remotra de novo e gravar o remotra.json que ele devolve.",
    en: "This project's remotra.json gives the API {value}, which is not a Remotra API. Nothing was sent. Ask the agent to run Remotra's init again and write the remotra.json it returns.",
    "es-419":
      "El remotra.json de este proyecto da la API {value}, que no es una API de Remotra. No se envió nada. Pídele al agente que ejecute el init de Remotra de nuevo y guarde el remotra.json que devuelve.",
  },
  sync_done: {
    "pt-BR": "Fatos enviados: geração {generation}, {accepted} arquivos.",
    en: "Facts sent: generation {generation}, {accepted} files.",
    "es-419": "Hechos enviados: generación {generation}, {accepted} archivos.",
  },
  init_migrated: {
    "pt-BR":
      "Projeto das metodologias de origem migrado: graph/ preservado, com o motor e o método do produto. {files} arquivos lidos.",
    en: "Project from the source methodologies migrated: graph/ kept, now with the product's engine and method. {files} files read.",
    "es-419":
      "Proyecto de las metodologías de origen migrado: graph/ conservado, con el motor y el método del producto. {files} archivos leídos.",
  },
  profiles_missing: {
    "pt-BR":
      "Este projeto não tem os perfis de leitura em graph/profiles/, e nada foi gravado. Peça ao agente para rodar o init do Remotra de novo: ele entrega os perfis.",
    en: "This project has no reading profiles in graph/profiles/, and nothing was written. Ask the agent to run Remotra's init again: it delivers the profiles.",
    "es-419":
      "Este proyecto no tiene los perfiles de lectura en graph/profiles/, y no se escribió nada. Pídele al agente que vuelva a ejecutar el init de Remotra: entrega los perfiles.",
  },
  init_legacy_layout: {
    "pt-BR":
      "Esta pasta está no layout antigo do Dev (graph/graph.py), e nada foi gravado. Peça ao agente para passá-la ao layout novo antes.",
    en: "This folder uses the old Dev layout (graph/graph.py), and nothing was written. Ask the agent to move it to the new layout first.",
    "es-419":
      "Esta carpeta usa la estructura antigua de Dev (graph/graph.py), y no se escribió nada. Pídele al agente que la pase a la estructura nueva antes.",
  },
  // The product accepts only the current format; the line says what to do.
  init_old_reviews: {
    "pt-BR":
      "{count} registros de revisão desta pasta estão num formato antigo (schema 1 ou 2), e nada foi gravado. Peça ao agente para convertê-los antes com o motor da metodologia de origem (graph.py migrate apply --to 3) e rode remotra init de novo.",
    en: "{count} review records in this folder use an old format (schema 1 or 2), and nothing was written. Ask the agent to convert them first with the source methodology's engine (graph.py migrate apply --to 3), then run remotra init again.",
    "es-419":
      "{count} registros de revisión de esta carpeta usan un formato antiguo (schema 1 o 2), y no se escribió nada. Pídele al agente que los convierta antes con el motor de la metodología de origen (graph.py migrate apply --to 3) y vuelve a ejecutar remotra init.",
  },
  sync_omitted: {
    "pt-BR":
      "{path} ficou de fora dos fatos: passa sozinho do limite {limit} de um arquivo. Os outros arquivos foram.",
    en: "{path} was left out of the facts: on its own it exceeds the {limit} limit for one file. The other files went.",
    "es-419":
      "{path} quedó fuera de los hechos: por sí solo supera el límite {limit} de un archivo. Los demás archivos se enviaron.",
  },
  sync_profile_unknown: {
    "pt-BR":
      "O arquivo {path} não é o que o Remotra entregou. Nada foi enviado. Peça ao agente para chamar o init do Remotra de novo nesta pasta e gravar esse arquivo como veio.",
    en: "The file {path} is not the one Remotra gave. Nothing was sent. Ask the agent to call Remotra's init again in this folder and to write that file as it came.",
    "es-419":
      "El archivo {path} no es el que entregó Remotra. No se envió nada. Pídele al agente que vuelva a llamar al init de Remotra en esta carpeta y que escriba ese archivo tal como vino.",
  },
  sync_folder_missing: {
    "pt-BR":
      "Este CLI não achou a pasta {folder} em {place}, e o Remotra já conhecia {count} arquivo(s) dela. Nada foi enviado. Se ela mudou de nome ou de lugar, ponha-a de volta e rode remotra sync de novo. Se ela foi removida de propósito, rode remotra sync --folder-removed {folder}: os arquivos dela saem do Remotra.",
    en: "This CLI did not find the folder {folder} in {place}, and Remotra already knew {count} file(s) of it. Nothing was sent. If it was renamed or moved, put it back and run remotra sync again. If it was removed on purpose, run remotra sync --folder-removed {folder}: its files leave Remotra.",
    "es-419":
      "Este CLI no encontró la carpeta {folder} en {place}, y Remotra ya conocía {count} archivo(s) de ella. No se envió nada. Si cambió de nombre o de lugar, vuelve a ponerla y ejecuta remotra sync de nuevo. Si se quitó a propósito, ejecuta remotra sync --folder-removed {folder}: sus archivos salen de Remotra.",
  },
  sync_folder_found: {
    "pt-BR":
      "A pasta {folder} está em {place}. Nada foi enviado. Rode remotra sync sem --folder-removed.",
    en: "The folder {folder} is in {place}. Nothing was sent. Run remotra sync without --folder-removed.",
    "es-419":
      "La carpeta {folder} está en {place}. No se envió nada. Ejecuta remotra sync sin --folder-removed.",
  },
  sync_folder_removed_usage: {
    "pt-BR": "Uso: remotra sync --folder-removed <pasta>. Nada foi enviado.",
    en: "Usage: remotra sync --folder-removed <folder>. Nothing was sent.",
    "es-419": "Uso: remotra sync --folder-removed <carpeta>. No se envió nada.",
  },
  sync_not_sent: {
    "pt-BR":
      "{count} registro(s) ficaram de fora dos fatos porque o servidor não os aceitaria (o primeiro: {path}, {reason}). O resto foi enviado.",
    en: "{count} record(s) were left out of the facts because the server would not accept them (the first: {path}, {reason}). The rest was sent.",
    "es-419":
      "{count} registro(s) quedaron fuera de los hechos porque el servidor no los aceptaría (el primero: {path}, {reason}). El resto se envió.",
  },
  sync_interrupted: {
    "pt-BR":
      "O envio parou no lote {index} de {total}, e nada foi publicado. Rode remotra sync de novo para continuar de onde parou.",
    en: "The upload stopped at batch {index} of {total}, and nothing was published. Run remotra sync again to continue where it stopped.",
    "es-419":
      "El envío se detuvo en el lote {index} de {total}, y no se publicó nada. Ejecuta remotra sync de nuevo para continuar donde se detuvo.",
  },
  sync_resumed: {
    "pt-BR": "Envio retomado a partir do lote {index}.",
    en: "Upload resumed from batch {index}.",
    "es-419": "Envío reanudado desde el lote {index}.",
  },
  sync_unreadable: {
    "pt-BR":
      "Este CLI não conseguiu ler {path} nesta pasta, e nada foi enviado. Peça ao agente para conferir as permissões e rodar remotra sync de novo.",
    en: "This CLI could not read {path} in this folder, and nothing was sent. Ask the agent to check the permissions and run remotra sync again.",
    "es-419":
      "Este CLI no pudo leer {path} en esta carpeta, y no se envió nada. Pídele al agente que revise los permisos y vuelva a ejecutar remotra sync.",
  },
  // `remotra sync --last` (the texts the owner approved)
  sync_last: {
    "pt-BR":
      "Nada mudou nesta pasta desde o último envio (geração {generation}). Nada foi enviado.",
    en: "Nothing changed in this folder since the last upload (generation {generation}). Nothing was sent.",
    "es-419":
      "Nada cambió en esta carpeta desde el último envío (generación {generation}). No se envió nada.",
  },
  sync_last_changed: {
    "pt-BR":
      "Esta pasta mudou desde o último envio, ou ainda não houve um. Peça ao agente para rodar remotra sync.",
    en: "This folder changed since the last upload, or there was none yet. Ask the agent to run remotra sync.",
    "es-419":
      "Esta carpeta cambió desde el último envío, o todavía no hubo uno. Pídele al agente que ejecute remotra sync.",
  },
  sync_read_failed: {
    "pt-BR":
      "Este CLI não conseguiu ler {path} nesta pasta ({count} caminho(s) ao todo). O resto dos fatos foi enviado, mas o índice do projeto fica como estava até a leitura voltar. Peça ao agente para conferir as permissões e rodar remotra sync de novo.",
    en: "This CLI could not read {path} in this folder ({count} path(s) in all). The rest of the facts was sent, but the project index stays as it was until reading works again. Ask the agent to check the permissions and run remotra sync again.",
    "es-419":
      "Este CLI no pudo leer {path} en esta carpeta ({count} ruta(s) en total). El resto de los hechos se envió, pero el índice del proyecto queda como estaba hasta que la lectura vuelva a funcionar. Pídele al agente que revise los permisos y vuelva a ejecutar remotra sync.",
  },
  sync_refused: {
    "pt-BR": "O servidor recusou os fatos ({code}). Peça ao agente para conferir o projeto.",
    en: "The server refused the facts ({code}). Ask the agent to check the project.",
    "es-419": "El servidor rechazó los hechos ({code}). Pídele al agente que revise el proyecto.",
  },
  // Waiting for the index after the upload.
  sync_index_queued: {
    "pt-BR": "Índice na fila para o cálculo…",
    en: "Index queued for calculation…",
    "es-419": "Índice en la cola para el cálculo…",
  },
  sync_index_load: {
    "pt-BR": "Índice em cálculo: lendo os fatos ({done} de {total}).",
    en: "Index being calculated: reading the facts ({done} of {total}).",
    "es-419": "Índice en cálculo: leyendo los hechos ({done} de {total}).",
  },
  sync_index_build: {
    "pt-BR": "Índice em cálculo: montando o índice ({done} de {total}).",
    en: "Index being calculated: building the index ({done} of {total}).",
    "es-419": "Índice en cálculo: armando el índice ({done} de {total}).",
  },
  sync_index_write: {
    "pt-BR": "Índice em cálculo: gravando ({done} de {total}).",
    en: "Index being calculated: saving ({done} of {total}).",
    "es-419": "Índice en cálculo: guardando ({done} de {total}).",
  },
  sync_index_ready: {
    "pt-BR": "Índice pronto: geração {generation}.",
    en: "Index ready: generation {generation}.",
    "es-419": "Índice listo: generación {generation}.",
  },
  sync_index_failed: {
    "pt-BR":
      "Os fatos foram guardados, mas o índice não foi calculado. O agente continua com o índice anterior; rode remotra sync de novo para tentar outra vez.",
    en: "The facts were saved, but the index was not calculated. The agent keeps the previous index; run remotra sync again to try once more.",
    "es-419":
      "Los hechos se guardaron, pero el índice no se calculó. El agente sigue con el índice anterior; ejecuta remotra sync de nuevo para intentarlo otra vez.",
  },
  sync_index_still_computing: {
    "pt-BR":
      "O índice continua em cálculo depois de {minutes} minutos. O agente recebe o índice anterior até ele ficar pronto; para acompanhar, peça ao agente o status do projeto.",
    en: "The index is still being calculated after {minutes} minutes. The agent gets the previous index until it is ready; to follow it, ask the agent for the project status.",
    "es-419":
      "El índice sigue en cálculo después de {minutes} minutos. El agente recibe el índice anterior hasta que esté listo; para seguirlo, pídele al agente el estado del proyecto.",
  },
  sync_index_computing: {
    "pt-BR":
      "O índice está em cálculo. O agente recebe o índice anterior até ele ficar pronto; para acompanhar, peça ao agente o status do projeto.",
    en: "The index is being calculated. The agent gets the previous index until it is ready; to follow it, ask the agent for the project status.",
    "es-419":
      "El índice está en cálculo. El agente recibe el índice anterior hasta que esté listo; para seguirlo, pídele al agente el estado del proyecto.",
  },
  // `remotra review` and `remotra graph`.
  graph_missing: {
    "pt-BR": "Esta pasta não tem graph/. Peça ao agente para rodar remotra init.",
    en: "This folder has no graph/. Ask the agent to run remotra init.",
    "es-419": "Esta carpeta no tiene graph/. Pídele al agente que ejecute remotra init.",
  },
  review_recorded: {
    "pt-BR": "Revisão gravada para a relação {edge}.",
    en: "Review recorded for relation {edge}.",
    "es-419": "Revisión registrada para la relación {edge}.",
  },
  review_unchanged: {
    "pt-BR": "Esta revisão já estava gravada; nada mudou.",
    en: "This review was already recorded; nothing changed.",
    "es-419": "Esta revisión ya estaba registrada; nada cambió.",
  },
  review_never: {
    "pt-BR": "Esta relação ainda não tem revisão: leia as duas pontas inteiras antes de revisar.",
    en: "This relation has no review yet: read both ends in full before reviewing.",
    "es-419":
      "Esta relación todavía no tiene revisión: lee los dos extremos completos antes de revisar.",
  },
  review_diff_ready: {
    "pt-BR": "{changed} ponta(s) mudaram desde a última revisão; a revisão por diff vale.",
    en: "{changed} end(s) changed since the last review; a diff review is valid.",
    "es-419":
      "{changed} extremo(s) cambiaron desde la última revisión; la revisión por diff es válida.",
  },
  review_diff_full: {
    "pt-BR":
      "{changed} ponta(s) mudaram desde a última revisão; a revisão por diff não vale: leia as duas pontas inteiras.",
    en: "{changed} end(s) changed since the last review; a diff review is not valid: read both ends in full.",
    "es-419":
      "{changed} extremo(s) cambiaron desde la última revisión; la revisión por diff no es válida: lee los dos extremos completos.",
  },
  erase_planned: {
    "pt-BR": "{count} cópia(s) deste trecho seriam apagadas. Rode de novo com --apply para apagar.",
    en: "{count} copy(ies) of this passage would be erased. Run again with --apply to erase.",
    "es-419":
      "Se borrarían {count} copia(s) de este fragmento. Vuelve a ejecutar con --apply para borrar.",
  },
  erase_done: {
    "pt-BR": "{count} cópia(s) deste trecho apagadas; a operação ficou registrada, sem o texto.",
    en: "{count} copy(ies) of this passage erased; the operation was recorded, without the text.",
    "es-419":
      "{count} copia(s) de este fragmento borradas; la operación quedó registrada, sin el texto.",
  },
  erase_nothing: {
    "pt-BR": "Não há cópia gravada deste trecho; nada a apagar.",
    en: "There is no recorded copy of this passage; nothing to erase.",
    "es-419": "No hay copia registrada de este fragmento; nada que borrar.",
  },
  gc_planned: {
    "pt-BR": "{count} cópia(s) sem revisão que as cite. Rode de novo com --apply para removê-las.",
    en: "{count} copy(ies) with no review citing them. Run again with --apply to remove them.",
    "es-419":
      "{count} copia(s) sin revisión que las cite. Vuelve a ejecutar con --apply para quitarlas.",
  },
  gc_done: {
    "pt-BR": "{count} cópia(s) sem revisão removidas.",
    en: "{count} copy(ies) with no review removed.",
    "es-419": "{count} copia(s) sin revisión quitadas.",
  },
  link_refused: {
    "pt-BR":
      "{path} é um link, ou a pasta do Git, e o Remotra não lê nem grava ali. O comando parou. Use nesse lugar um arquivo ou uma pasta de verdade.",
    en: "{path} is a link, or Git's own folder, and Remotra neither reads nor writes there. The command stopped. Use a real file or folder in that place.",
    "es-419":
      "{path} es un enlace, o la carpeta de Git, y Remotra no lee ni guarda allí. El comando se detuvo. Usa en ese lugar un archivo o una carpeta real.",
  },
  outside_project: {
    "pt-BR":
      "{path} leva para fora da pasta do projeto, e o Remotra só lê e grava dentro dela. O comando parou ali. Se não foi você quem criou esse atalho, confira de onde veio este projeto.",
    en: "{path} leads outside the project folder, and Remotra only reads and writes inside it. The command stopped there. If you did not create this link, check where this project came from.",
    "es-419":
      "{path} lleva fuera de la carpeta del proyecto, y Remotra solo lee y guarda dentro de ella. El comando se detuvo allí. Si no creaste este enlace, revisa de dónde vino este proyecto.",
  },
  write_refused: {
    "pt-BR": "Nada foi gravado ({code}). Peça ao agente para conferir a relação.",
    en: "Nothing was recorded ({code}). Ask the agent to check the relation.",
    "es-419": "No se registró nada ({code}). Pídele al agente que revise la relación.",
  },
  graph_planned: {
    "pt-BR": "Plano de {operation}: {count} relação(ões). Nada foi gravado.",
    en: "Plan for {operation}: {count} relation(s). Nothing was recorded.",
    "es-419": "Plan de {operation}: {count} relación(es). No se registró nada.",
  },
  graph_applied: {
    "pt-BR": "{operation} gravado: {count} relação(ões).",
    en: "{operation} recorded: {count} relation(s).",
    "es-419": "{operation} registrado: {count} relación(es).",
  },
  graph_refused: {
    "pt-BR": "{operation} recusado ({code}); nada foi gravado.",
    en: "{operation} refused ({code}); nothing was recorded.",
    "es-419": "{operation} rechazado ({code}); no se registró nada.",
  },
  graph_sync_skipped: {
    "pt-BR":
      "O remotra sync do fim não rodou ({code}); a operação ficou gravada. Rode remotra sync depois.",
    en: "The final remotra sync did not run ({code}); the operation was recorded. Run remotra sync later.",
    "es-419":
      "El remotra sync final no se ejecutó ({code}); la operación quedó registrada. Ejecuta remotra sync después.",
  },
  split_planned: {
    "pt-BR": "A divisão de {document} confere: os mesmos {count} endereço(s). Nada foi gravado.",
    en: "The split of {document} checks out: the same {count} address(es). Nothing was recorded.",
    "es-419":
      "La división de {document} coincide: las mismas {count} dirección(es). No se registró nada.",
  },
  split_applied: {
    "pt-BR":
      "Divisão de {document} gravada: os mesmos {count} endereço(s); nenhuma relação nem revisão mudou.",
    en: "Split of {document} recorded: the same {count} address(es); no relation or review changed.",
    "es-419":
      "División de {document} registrada: las mismas {count} dirección(es); ninguna relación ni revisión cambió.",
  },
  split_mismatch: {
    "pt-BR":
      "A divisão de {document} mudou o inventário: {count} diferença(s); nada foi gravado. Refaça a divisão só entre seções, sem texto novo.",
    en: "The split of {document} changed the inventory: {count} difference(s); nothing was recorded. Redo the split only between sections, with no new text.",
    "es-419":
      "La división de {document} cambió el inventario: {count} diferencia(s); no se registró nada. Rehaz la división solo entre secciones, sin texto nuevo.",
  },
  reconcile_applied: {
    "pt-BR": "Reconcile gravado: {count} item(ns).",
    en: "Reconcile recorded: {count} item(s).",
    "es-419": "Reconcile registrado: {count} elemento(s).",
  },
  reconcile_resumed: {
    "pt-BR": "Reconcile retomado: {count} item(ns); o que faltava foi gravado.",
    en: "Reconcile resumed: {count} item(s); what was missing was recorded.",
    "es-419": "Reconcile retomado: {count} elemento(s); se registró lo que faltaba.",
  },
  addresses_written: {
    "pt-BR": "Inventário de endereços gravado em {path}: {count} endereço(s).",
    en: "Address inventory written to {path}: {count} address(es).",
    "es-419": "Inventario de direcciones guardado en {path}: {count} dirección(es).",
  },
  addresses_listed: {
    "pt-BR": "Inventário de endereços: {count} endereço(s). Use --out <arquivo> para gravá-lo.",
    en: "Address inventory: {count} address(es). Use --out <file> to write it.",
    "es-419":
      "Inventario de direcciones: {count} dirección(es). Usa --out <archivo> para guardarlo.",
  },
  review_usage: {
    "pt-BR":
      "Uso: remotra review <relação> --reason <motivo> [--basis full|diff] [--diff [--show]] | --erase-copy <endereço> [--apply] | --gc [--apply] [--json]",
    en: "Usage: remotra review <relation> --reason <reason> [--basis full|diff] [--diff [--show]] | --erase-copy <address> [--apply] | --gc [--apply] [--json]",
    "es-419":
      "Uso: remotra review <relación> --reason <motivo> [--basis full|diff] [--diff [--show]] | --erase-copy <dirección> [--apply] | --gc [--apply] [--json]",
  },
  graph_usage: {
    "pt-BR":
      "Uso: remotra graph baseline plan|apply --stage <etapa> | remotra graph readdress|split plan|apply --input <arquivo> | remotra graph reconcile --input <arquivo> | remotra graph addresses [--id <documento>] [--out <arquivo>] [--json]",
    en: "Usage: remotra graph baseline plan|apply --stage <stage> | remotra graph readdress|split plan|apply --input <file> | remotra graph reconcile --input <file> | remotra graph addresses [--id <document>] [--out <file>] [--json]",
    "es-419":
      "Uso: remotra graph baseline plan|apply --stage <etapa> | remotra graph readdress|split plan|apply --input <archivo> | remotra graph reconcile --input <archivo> | remotra graph addresses [--id <documento>] [--out <archivo>] [--json]",
  },
  // `remotra find`, with the `usage`.
  find_result: {
    "pt-BR": "{address}  {path}:{line}  {title}",
    en: "{address}  {path}:{line}  {title}",
    "es-419": "{address}  {path}:{line}  {title}",
  },
  find_found: {
    "pt-BR": "{count} endereço(s) para «{terms}».",
    en: "{count} address(es) for “{terms}”.",
    "es-419": "{count} dirección(es) para «{terms}».",
  },
  // `find` also searches the body of the sections.
  find_none: {
    "pt-BR":
      "Nenhum endereço achado para «{terms}» nos títulos, seções, códigos, registros e no corpo das seções desta pasta.",
    en: "No address found for “{terms}” in the titles, sections, codes, records and section bodies of this folder.",
    "es-419":
      "No se encontró ninguna dirección para «{terms}» en los títulos, secciones, códigos, registros y en el cuerpo de las secciones de esta carpeta.",
  },
  find_usage: {
    "pt-BR": "Uso: remotra find <termos…> [--limit N] [--json]. N vai de 1 a 200; o padrão é 10.",
    en: "Usage: remotra find <terms…> [--limit N] [--json]. N goes from 1 to 200; the default is 10.",
    "es-419":
      "Uso: remotra find <términos…> [--limit N] [--json]. N va de 1 a 200; el valor por defecto es 10.",
  },
  // the hooks (the texts the owner approved)
  attention_line: {
    "pt-BR": "Antes, isto está pendente: {items}. Peça o status ao MCP do Remotra para ver tudo.",
    en: "Before this, this is pending: {items}. Ask the Remotra MCP for status to see everything.",
    "es-419":
      "Antes, esto está pendiente: {items}. Pide el status al MCP de Remotra para verlo todo.",
  },
  // the line at the end of a turn, one sentence for each thing that depends on the person (the texts the owner approved)
  person_no_git_repository: {
    "pt-BR":
      "Esta pasta ainda não tem o Git, que guarda o histórico do projeto. O agente vai pedir o seu sim para criá-lo.",
    en: "This folder does not have Git yet, which keeps the project's history. The agent will ask for your yes to set it up.",
    "es-419":
      "Esta carpeta todavía no tiene Git, que guarda el historial del proyecto. El agente te pedirá tu sí para crearlo.",
  },
  person_git_missing: {
    "pt-BR":
      "O Git não está instalado nesta máquina. O agente vai pedir o seu sim para instalá-lo.",
    en: "Git is not installed on this machine. The agent will ask for your yes to install it.",
    "es-419": "Git no está instalado en esta máquina. El agente te pedirá tu sí para instalarlo.",
  },
  person_hooks_inactive: {
    "pt-BR":
      "As conferências automáticas (hooks) não estão ativas nesta máquina. O agente vai pedir o seu sim para ativá-las.",
    en: "The automatic checks (hooks) are not active on this machine. The agent will ask for your yes to activate them.",
    "es-419":
      "Las comprobaciones automáticas (hooks) no están activas en esta máquina. El agente te pedirá tu sí para activarlas.",
  },
  person_hooks_outdated: {
    "pt-BR":
      "As conferências automáticas (hooks) deste projeto são de uma versão mais antiga do Remotra. O agente vai pedir o seu sim para instalá-las de novo.",
    en: "This project's automatic checks (hooks) are from an older version of Remotra. The agent will ask for your yes to install them again.",
    "es-419":
      "Las comprobaciones automáticas (hooks) de este proyecto son de una versión más antigua de Remotra. El agente te pedirá tu sí para instalarlas de nuevo.",
  },
  person_awaiting_one: {
    "pt-BR": "1 decisão do projeto espera a sua resposta. O agente vai trazer a pergunta.",
    en: "1 project decision is waiting for your answer. The agent will bring you the question.",
    "es-419": "1 decisión del proyecto espera tu respuesta. El agente te traerá la pregunta.",
  },
  person_awaiting_many: {
    "pt-BR":
      "{count} decisões do projeto esperam a sua resposta. O agente vai trazer as perguntas.",
    en: "{count} project decisions are waiting for your answer. The agent will bring you the questions.",
    "es-419":
      "{count} decisiones del proyecto esperan tu respuesta. El agente te traerá las preguntas.",
  },
  hook_approval_notice: {
    "pt-BR":
      "Remotra: o agente está marcando algo como aprovado ou verificado, ou tirando uma aprovação. Confirme que você olhou.",
    en: "Remotra: the agent is marking something as approved or verified, or taking an approval back. Confirm that you looked at it.",
    "es-419":
      "Remotra: el agente está marcando algo como aprobado o verificado, o quitando una aprobación. Confirma que lo miraste.",
  },
  hook_legal_notice: {
    "pt-BR":
      "Remotra: o agente está gravando um texto jurídico (legal/). Confirme que você pediu esta mudança.",
    en: "Remotra: the agent is writing a legal text (legal/). Confirm that you asked for this change.",
    "es-419":
      "Remotra: el agente está escribiendo un texto jurídico (legal/). Confirma que pediste este cambio.",
  },
  hooks_usage: {
    "pt-BR":
      "Uso: remotra hooks plan --agent <id> | install --agent <id> --consent <grupos> | status | remove [--agent <id> | --all] | rules [--json]",
    en: "Usage: remotra hooks plan --agent <id> | install --agent <id> --consent <groups> | status | remove [--agent <id> | --all] | rules [--json]",
    "es-419":
      "Uso: remotra hooks plan --agent <id> | install --agent <id> --consent <grupos> | status | remove [--agent <id> | --all] | rules [--json]",
  },
  hooks_group_context: {
    "pt-BR": "context: relê o estado do projeto ao abrir a sessão e depois de compactar.",
    en: "context: rereads the project state when the session opens and after compaction.",
    "es-419":
      "context: vuelve a leer el estado del proyecto al abrir la sesión y después de compactar.",
  },
  hooks_group_turn: {
    "pt-BR": "turn: avisa o agente, uma vez, do que ficou pendente no fim do turno anterior.",
    en: "turn: tells the agent, once, what became pending at the end of the previous turn.",
    "es-419":
      "turn: avisa al agente, una vez, de lo que quedó pendiente al final del turno anterior.",
  },
  hooks_group_sync: {
    "pt-BR": "sync: roda um remotra sync agrupado 20 s depois da última edição em dossier/.",
    en: "sync: runs one grouped remotra sync 20 s after the last edit under dossier/.",
    "es-419":
      "sync: ejecuta un remotra sync agrupado 20 s después de la última edición en dossier/.",
  },
  hooks_group_git: {
    "pt-BR":
      "git: recusa um commit com segredo, .env ou registro do grafo quebrado, e um push com relação quebrada.",
    en: "git: refuses a commit with a secret, a .env or a broken graph record, and a push with a broken relation.",
    "es-419":
      "git: rechaza un commit con un secreto, un .env o un registro del grafo roto, y un push con una relación rota.",
  },
  hooks_group_guards: {
    "pt-BR":
      "guards: nega a edição à mão de graph/ e a leitura de .env, e pede o sim antes de gravar em legal/ ou de marcar algo como aprovado.",
    en: "guards: denies hand edits of graph/ and reading .env, and asks before writing legal/ or marking something as approved.",
    "es-419":
      "guards: niega la edición a mano de graph/ y la lectura de .env, y pide el sí antes de escribir en legal/ o de marcar algo como aprobado.",
  },
  hooks_legal_codex: {
    "pt-BR":
      "No Codex, que não tem pedido de confirmação nos hooks, a trava de legal/ não para a gravação: só avisa a pessoa na hora.",
    en: "In Codex, which has no confirmation in hooks, the legal/ guard does not stop the write: it only warns the person at once.",
    "es-419":
      "En Codex, que no tiene pedido de confirmación en los hooks, la traba de legal/ no detiene la escritura: solo avisa a la persona en el momento.",
  },
  hooks_legal_antigravity: {
    "pt-BR":
      "No Antigravity CLI, a trava de legal/ nega toda gravação do agente, porque os modos auto e accept-edits aprovam sozinhos um pedido de confirmação. Para mudar um texto jurídico, a pessoa edita à mão ou abre legal/ por alguns minutos com remotra legal open no próprio terminal, e digita o código que ele mostra (remotra legal close fecha antes). O shell do agente continua fora da trava.",
    en: "In Antigravity CLI, the legal/ guard denies every write by the agent, because the auto and accept-edits modes approve a confirmation by themselves. To change a legal text, the person edits it by hand or opens legal/ for a few minutes with remotra legal open in their own terminal, and types the code it shows (remotra legal close ends it sooner). The agent's shell stays outside the guard.",
    "es-419":
      "En Antigravity CLI, la traba de legal/ niega toda escritura del agente, porque los modos auto y accept-edits aprueban solos un pedido de confirmación. Para cambiar un texto jurídico, la persona edita a mano o abre legal/ por unos minutos con remotra legal open en su propia terminal, y escribe el código que muestra (remotra legal close lo cierra antes). El shell del agente sigue fuera de la traba.",
  },
  hooks_plan_file: {
    "pt-BR": "  {action} {path} ({agent})",
    en: "  {action} {path} ({agent})",
    "es-419": "  {action} {path} ({agent})",
  },
  hooks_plan_skipped: {
    "pt-BR": "  sem mudança em {path}: {reason}",
    en: "  no change to {path}: {reason}",
    "es-419": "  sin cambio en {path}: {reason}",
  },
  hooks_plan_ask: {
    "pt-BR":
      "Nada é gravado sem o sim da pessoa. Com o sim: remotra hooks install --agent {agent} --consent {groups}",
    en: "Nothing is written without the person's yes. With the yes: remotra hooks install --agent {agent} --consent {groups}",
    "es-419":
      "No se escribe nada sin el sí de la persona. Con el sí: remotra hooks install --agent {agent} --consent {groups}",
  },
  hooks_inactive: {
    "pt-BR":
      "Os hooks do Remotra não estão ativos nesta máquina: mostre à pessoa `remotra hooks plan --agent <id>` e pergunte se ela quer instalar.",
    en: "Remotra hooks are not active on this machine: show the person `remotra hooks plan --agent <id>` and ask whether they want to install them.",
    "es-419":
      "Los hooks de Remotra no están activos en esta máquina: muéstrale a la persona `remotra hooks plan --agent <id>` y pregúntale si quiere instalarlos.",
  },
  hooks_undecided: {
    "pt-BR":
      "Os hooks do Remotra ainda não foram decididos: mostre à pessoa remotra hooks plan --agent <id> e pergunte. Com um não: remotra hooks install --agent <id> --consent none.",
    en: "The Remotra hooks are not decided yet: show the person remotra hooks plan --agent <id> and ask. With a no: remotra hooks install --agent <id> --consent none.",
    "es-419":
      "Los hooks de Remotra todavía no se decidieron: muéstrale a la persona remotra hooks plan --agent <id> y pregunta. Con un no: remotra hooks install --agent <id> --consent none.",
  },
  hooks_outdated: {
    "pt-BR":
      "Os hooks do Remotra neste projeto são de uma versão mais antiga do CLI: mostre à pessoa remotra hooks plan --agent <id> e, com o sim dela, instale de novo.",
    en: "The Remotra hooks of this project are from an older version of the CLI: show the person remotra hooks plan --agent <id> and, with their yes, install them again.",
    "es-419":
      "Los hooks de Remotra de este proyecto son de una versión más antigua del CLI: muéstrale a la persona remotra hooks plan --agent <id> y, con su sí, instálalos de nuevo.",
  },
  hooks_declined: {
    "pt-BR": "Nada foi instalado: o não da pessoa aos hooks ficou registrado nesta máquina.",
    en: "Nothing was installed: the person's no to the hooks is recorded on this machine.",
    "es-419":
      "No se instaló nada: el no de la persona a los hooks quedó registrado en esta máquina.",
  },
  hooks_consent_missing: {
    "pt-BR": "Nada foi gravado: o install pede --consent com os grupos que a pessoa aprovou.",
    en: "Nothing was written: install needs --consent with the groups the person approved.",
    "es-419":
      "No se escribió nada: install necesita --consent con los grupos que la persona aprobó.",
  },
  hooks_installed: {
    "pt-BR": "Hooks instalados ({agents}): {count} arquivo(s) gravado(s).",
    en: "Hooks installed ({agents}): {count} file(s) written.",
    "es-419": "Hooks instalados ({agents}): {count} archivo(s) escrito(s).",
  },
  hooks_reopen: {
    "pt-BR":
      "Peça à pessoa para fechar e abrir o agente de novo: os hooks só carregam quando a sessão começa.",
    en: "Ask the person to close and reopen the agent: the hooks load only when a session starts.",
    "es-419":
      "Pide a la persona que cierre y vuelva a abrir el agente: los hooks solo se cargan al iniciar la sesión.",
  },
  hooks_trust_codex: {
    "pt-BR": "No Codex, a pessoa confia os hooks no /hooks, e de novo a cada mudança.",
    en: "In Codex, the person trusts the hooks in /hooks, and again after each change.",
    "es-419": "En Codex, la persona confía en los hooks en /hooks, y de nuevo tras cada cambio.",
  },
  hooks_trust_claude: {
    "pt-BR": "No Claude Code, os hooks rodam depois de a pessoa confiar nesta pasta.",
    en: "In Claude Code, the hooks run once the person trusts this folder.",
    "es-419":
      "En Claude Code, los hooks se ejecutan después de que la persona confíe en esta carpeta.",
  },
  hooks_launch_inside: {
    "pt-BR":
      "O CLI está dentro da pasta do projeto, e os hooks só rodam um CLI fora dela. Instale o CLI na pasta do usuário.",
    en: "The CLI is inside the project folder, and the hooks only run a CLI outside it. Install the CLI in the user folder.",
    "es-419":
      "El CLI está dentro de la carpeta del proyecto, y los hooks solo ejecutan un CLI fuera de ella. Instala el CLI en la carpeta del usuario.",
  },
  hooks_removed: {
    "pt-BR": "Hooks removidos: {count} arquivo(s) devolvido(s), limpo(s) ou apagado(s).",
    en: "Hooks removed: {count} file(s) restored, cleaned or deleted.",
    "es-419": "Hooks eliminados: {count} archivo(s) restaurado(s), limpiado(s) o borrado(s).",
  },
  hooks_removed_hand: {
    "pt-BR":
      "Mudado à mão depois da instalação: {paths}. Perdeu só as entradas do Remotra, e a formatação pode ter mudado.",
    en: "Changed by hand after the install: {paths}. It lost only the Remotra entries, and its formatting may have changed.",
    "es-419":
      "Cambiado a mano después de la instalación: {paths}. Perdió solo las entradas de Remotra, y su formato puede haber cambiado.",
  },
  hooks_removed_none: {
    "pt-BR": "Nada a remover: nenhum hook do Remotra nesta pasta.",
    en: "Nothing to remove: no Remotra hooks in this folder.",
    "es-419": "Nada que eliminar: ningún hook de Remotra en esta carpeta.",
  },
  hooks_status_agent: {
    "pt-BR": "{agent}: {states}",
    en: "{agent}: {states}",
    "es-419": "{agent}: {states}",
  },
  hooks_status_git: {
    "pt-BR": "git: {state}",
    en: "git: {state}",
    "es-419": "git: {state}",
  },
  hooks_status_launch: {
    "pt-BR": "lançador do CLI: {state}; hooks nesta máquina: {active}",
    en: "CLI launcher: {state}; hooks on this machine: {active}",
    "es-419": "lanzador del CLI: {state}; hooks en esta máquina: {active}",
  },
  hooks_rules: {
    "pt-BR": "{count} regras nativas; --json mostra cada uma.",
    en: "{count} native rules; --json shows each one.",
    "es-419": "{count} reglas nativas; --json muestra cada una.",
  },
  hooks_no_git: {
    "pt-BR":
      "Esta pasta não é um repositório Git: proponha git init à pessoa antes da primeira rodada e rode só com o sim dela.",
    en: "This folder is not a Git repository: propose git init to the person before the first round and run it only with their yes.",
    "es-419":
      "Esta carpeta no es un repositorio Git: propón git init a la persona antes de la primera ronda y ejecútalo solo con su sí.",
  },
  hooks_git_missing: {
    "pt-BR":
      "O Git não está instalado: proponha à pessoa instalar o Git, na pasta do usuário e sem administrador quando der.",
    en: "Git is not installed: propose to the person to install Git, in the user folder and without admin rights when possible.",
    "es-419":
      "Git no está instalado: propón a la persona instalar Git, en la carpeta del usuario y sin administrador cuando se pueda.",
  },
  git_commit_refused: {
    "pt-BR": "O pre-commit do Remotra recusou o commit:",
    en: "Remotra pre-commit refused the commit:",
    "es-419": "El pre-commit de Remotra rechazó el commit:",
  },
  git_commit_unstage: {
    "pt-BR": "Tire o arquivo do commit com git restore --staged <arquivo> e não use --no-verify.",
    en: "Take the file out of the commit with git restore --staged <file>, and do not use --no-verify.",
    "es-419":
      "Saca el archivo del commit con git restore --staged <archivo> y no uses --no-verify.",
  },
  // what the search did not reach (the texts the owner approved)
  git_commit_unread: {
    "pt-BR":
      "Aviso do Remotra: {count} arquivo(s) deste commit não foram procurados por segredos, porque a busca passou de 10 segundos ou porque eles não abriram: {paths}. Confira você.",
    en: "Remotra notice: {count} file(s) in this commit were not searched for secrets, because the search went past 10 seconds or they did not open: {paths}. Please check them.",
    "es-419":
      "Aviso de Remotra: no se buscaron secretos en {count} archivo(s) de este commit, porque la búsqueda pasó de 10 segundos o porque no se abrieron: {paths}. Revísalos tú.",
  },
  git_commit_not_searched: {
    "pt-BR":
      "Aviso do Remotra: não consegui ler o que vai neste commit, e ele não foi procurado por segredos. Confira você.",
    en: "Remotra notice: what goes into this commit could not be read, and it was not searched for secrets. Please check it.",
    "es-419":
      "Aviso de Remotra: no pude leer lo que va en este commit, y no se buscaron secretos en él. Revísalo tú.",
  },
  git_problem_env: {
    "pt-BR": "{path}: um arquivo .env guarda segredos e nunca vai para o Git",
    en: "{path}: a .env file holds secrets and never goes into Git",
    "es-419": "{path}: un archivo .env guarda secretos y nunca va a Git",
  },
  git_problem_secret: {
    "pt-BR": "{path}: parece um segredo ({kind})",
    en: "{path}: looks like a secret ({kind})",
    "es-419": "{path}: parece un secreto ({kind})",
  },
  git_problem_record: {
    "pt-BR":
      "{path}: um registro do grafo fora do schema do motor ({count} problema(s)); grave-o só pelo Remotra CLI",
    en: "{path}: a graph record outside the engine's schema ({count} problem(s)); write it only through the Remotra CLI",
    "es-419":
      "{path}: un registro del grafo fuera del schema del motor ({count} problema(s)); escríbelo solo con el Remotra CLI",
  },
  git_push_refused: {
    "pt-BR":
      "O pre-push do Remotra recusou o push: {count} relação(ões) declarada(s) com o alvo inexistente:",
    en: "Remotra pre-push refused the push: {count} declared relation(s) with a missing target:",
    "es-419":
      "El pre-push de Remotra rechazó el push: {count} relación(es) declarada(s) con el destino inexistente:",
  },
  git_problem_relation: {
    "pt-BR": "{path} ({key}): o alvo não existe",
    en: "{path} ({key}): the target does not exist",
    "es-419": "{path} ({key}): el destino no existe",
  },
  hook_guard_graph: {
    "pt-BR":
      "Trava do Remotra: o graph/ só muda pelo Remotra CLI (remotra review, remotra graph); nunca o edite à mão.",
    en: "Remotra guard: graph/ only changes through the Remotra CLI (remotra review, remotra graph); never edit it by hand.",
    "es-419":
      "Traba de Remotra: graph/ solo cambia con el Remotra CLI (remotra review, remotra graph); nunca lo edites a mano.",
  },
  hook_guard_env: {
    "pt-BR":
      "Trava do Remotra: os arquivos .env e .env.* guardam segredos e o agente nunca os lê (o .env.example pode); peça à pessoa o que precisar.",
    en: "Remotra guard: .env and .env.* files hold secrets and are never read by the agent (.env.example is allowed); ask the person for what you need.",
    "es-419":
      "Traba de Remotra: los archivos .env y .env.* guardan secretos y el agente nunca los lee (.env.example sí); pide a la persona lo que necesites.",
  },
  hook_guard_legal: {
    "pt-BR":
      "Trava do Remotra: os textos jurídicos em legal/ só mudam a pedido da pessoa; confirme com ela antes de gravar.",
    en: "Remotra guard: the legal texts under legal/ change only when the person asks for it; confirm with the person before writing.",
    "es-419":
      "Traba de Remotra: los textos jurídicos en legal/ solo cambian a pedido de la persona; confirma con ella antes de escribir.",
  },
  hook_guard_legal_denied: {
    "pt-BR":
      "Trava do Remotra: os textos jurídicos em legal/ só mudam a pedido da pessoa, e este agente não consegue perguntar a ela aqui. Pare e pergunte à pessoa: ela mesma edita o arquivo, ou abre legal/ por alguns minutos com remotra legal open no próprio terminal (nunca rode você).",
    en: "Remotra guard: the legal texts under legal/ change only when the person asks for it, and this agent cannot ask them here. Stop and ask the person: they edit the file themselves, or open legal/ for a few minutes with remotra legal open in their own terminal (never run it yourself).",
    "es-419":
      "Traba de Remotra: los textos jurídicos en legal/ solo cambian a pedido de la persona, y este agente no puede preguntarle aquí. Detente y pregunta a la persona: ella misma edita el archivo, o abre legal/ por unos minutos con remotra legal open en su propia terminal (nunca lo ejecutes tú).",
  },
  hook_guard_legal_open: {
    "pt-BR":
      "Trava do Remotra: o remotra legal open é da pessoa, no próprio terminal; nunca o rode. Pergunte à pessoa o que ela quer mudar em legal/.",
    en: "Remotra guard: remotra legal open is for the person, in their own terminal; never run it. Ask the person what they want to change in legal/.",
    "es-419":
      "Traba de Remotra: remotra legal open es de la persona, en su propia terminal; nunca lo ejecutes. Pregunta a la persona qué quiere cambiar en legal/.",
  },
  legal_usage: {
    "pt-BR":
      "Uso: remotra legal open [--minutes N] (de 1 a 60; 10 sem a opção) | remotra legal close. Só a pessoa roda, no próprio terminal.",
    en: "Usage: remotra legal open [--minutes N] (1 to 60; 10 without the option) | remotra legal close. Only the person runs it, in their own terminal.",
    "es-419":
      "Uso: remotra legal open [--minutes N] (de 1 a 60; 10 sin la opción) | remotra legal close. Solo la persona lo ejecuta, en su propia terminal.",
  },
  legal_not_terminal: {
    "pt-BR":
      "Este comando é para a pessoa, no próprio terminal: ele abre legal/ ao agente por alguns minutos. Se você é um agente, não rode; peça à pessoa.",
    en: "This command is for the person, in their own terminal: it opens legal/ to the agent for a few minutes. If you are an agent, do not run it; ask the person.",
    "es-419":
      "Este comando es para la persona, en su propia terminal: abre legal/ al agente por unos minutos. Si eres un agente, no lo ejecutes; pídeselo a la persona.",
  },
  legal_confirm_prompt: {
    "pt-BR": "Para abrir legal/ ao agente, digite o código {code} e tecle Enter: ",
    en: "To open legal/ to the agent, type the code {code} and press Enter: ",
    "es-419": "Para abrir legal/ al agente, escribe el código {code} y pulsa Enter: ",
  },
  legal_not_confirmed: {
    "pt-BR":
      "O código não confere: legal/ continua fechado. Só a pessoa abre, no próprio terminal, digitando o código que o comando mostra. Se você é um agente, não rode; peça à pessoa.",
    en: "The code does not match: legal/ stays closed. Only the person opens it, in their own terminal, by typing the code the command shows. If you are an agent, do not run it; ask the person.",
    "es-419":
      "El código no coincide: legal/ sigue cerrado. Solo la persona lo abre, en su propia terminal, escribiendo el código que el comando muestra. Si eres un agente, no lo ejecutes; pídeselo a la persona.",
  },
  legal_no_project: {
    "pt-BR":
      "Esta pasta não está num projeto do Remotra (falta o remotra.json). Rode o comando na pasta do projeto.",
    en: "This folder is not in a Remotra project (no remotra.json). Run the command in the project folder.",
    "es-419":
      "Esta carpeta no está en un proyecto de Remotra (falta el remotra.json). Ejecuta el comando en la carpeta del proyecto.",
  },
  legal_opened: {
    "pt-BR":
      "legal/ aberto por {minutes} min, até {until}: no Antigravity, o agente pode gravar lá até essa hora (nos outros agentes, a trava não muda). Para fechar antes: remotra legal close.",
    en: "legal/ open for {minutes} min, until {until}: in Antigravity, the agent may write there until then (in the other agents, the guard does not change). To close it sooner: remotra legal close.",
    "es-419":
      "legal/ abierto por {minutes} min, hasta las {until}: en Antigravity, el agente puede escribir allí hasta entonces (en los otros agentes, la traba no cambia). Para cerrarlo antes: remotra legal close.",
  },
  legal_closed: {
    "pt-BR": "legal/ fechado: no Antigravity, a trava volta a negar a gravação do agente.",
    en: "legal/ closed: in Antigravity, the guard denies the agent's writes again.",
    "es-419": "legal/ cerrado: en Antigravity, la traba vuelve a negar la escritura del agente.",
  },
  hook_guard_approval: {
    "pt-BR":
      "Trava do Remotra: marcar algo como aprovado ou verificado, ou tirar a aprovação de um documento, é decisão da pessoa; confirme que ela olhou antes de gravar.",
    en: "Remotra guard: marking something as approved or verified, or taking a document's approval back, is the person's decision; confirm that they looked at it before writing.",
    "es-419":
      "Traba de Remotra: marcar algo como aprobado o verificado, o quitar la aprobación de un documento, es decisión de la persona; confirma que lo miró antes de escribir.",
  },
  hook_guard_failed: {
    "pt-BR":
      "A trava do Remotra falhou; pergunte à pessoa. Para sair: remotra hooks remove, ou REMOTRA_HOOKS=off no ambiente.",
    en: "The Remotra guard failed; ask the person. To get out: remotra hooks remove, or REMOTRA_HOOKS=off in the environment.",
    "es-419":
      "La traba de Remotra falló; pregunta a la persona. Para salir: remotra hooks remove, o REMOTRA_HOOKS=off en el entorno.",
  },
  usage: {
    "pt-BR":
      "Uso: remotra init | remotra login | remotra sync [--no-wait] [--last] | remotra find <termos…> [--json]",
    en: "Usage: remotra init | remotra login | remotra sync [--no-wait] [--last] | remotra find <terms…> [--json]",
    "es-419":
      "Uso: remotra init | remotra login | remotra sync [--no-wait] [--last] | remotra find <términos…> [--json]",
  },
  shell_usage: {
    "pt-BR": "Uso: remotra shell | remotra shell stop",
    en: "Usage: remotra shell | remotra shell stop",
    "es-419": "Uso: remotra shell | remotra shell stop",
  },
  shell_opened: {
    "pt-BR":
      "O painel abriu no navegador e lê esta pasta, só neste computador e sem mudar nada nela. Se ele não abriu, abra o projeto em {console}, no Chrome ou no Edge. Para encerrar a leitura: remotra shell stop.",
    en: "The panel opened in the browser and reads this folder, only on this computer and without changing anything in it. If it did not open, open the project at {console}, in Chrome or Edge. To end the reading: remotra shell stop.",
    "es-419":
      "El panel se abrió en el navegador y lee esta carpeta, solo en esta computadora y sin cambiar nada en ella. Si no se abrió, abre el proyecto en {console}, en Chrome o en Edge. Para terminar la lectura: remotra shell stop.",
  },
  shell_no_browser: {
    "pt-BR":
      "Sem navegador aqui, e o painel só lê a pasta no computador onde ela está. Abra o projeto em {console}, no Chrome ou no Edge desse computador.",
    en: "No browser here, and the panel only reads the folder on the computer where it is. Open the project at {console}, in Chrome or Edge on that computer.",
    "es-419":
      "No hay navegador aquí, y el panel solo lee la carpeta en la computadora donde está. Abre el proyecto en {console}, en Chrome o en Edge de esa computadora.",
  },
  shell_not_started: {
    "pt-BR":
      "A leitura local desta pasta não começou. O sandbox do agente costuma impedir: peça a ele para rodar remotra shell fora do sandbox.",
    en: "The local reading of this folder did not start. An agent's sandbox usually prevents it: ask the agent to run remotra shell outside the sandbox.",
    "es-419":
      "La lectura local de esta carpeta no comenzó. El sandbox del agente suele impedirlo: pídele que ejecute remotra shell fuera del sandbox.",
  },
  shell_not_answering: {
    "pt-BR":
      "A leitura local desta pasta já está aberta, mas não respondeu. Peça ao agente para rodar remotra shell stop e, depois, remotra shell.",
    en: "The local reading of this folder is already open, but did not answer. Ask the agent to run remotra shell stop and then remotra shell.",
    "es-419":
      "La lectura local de esta carpeta ya está abierta, pero no respondió. Pídele al agente que ejecute remotra shell stop y, después, remotra shell.",
  },
  shell_stopped: {
    "pt-BR": "Leitura local encerrada. O painel aberto no navegador deixa de ler esta pasta.",
    en: "Local reading ended. The panel open in the browser no longer reads this folder.",
    "es-419":
      "Lectura local terminada. El panel abierto en el navegador deja de leer esta carpeta.",
  },
  shell_not_running: {
    "pt-BR": "Nenhuma leitura local desta pasta está rodando.",
    en: "No local reading of this folder is running.",
    "es-419": "No hay ninguna lectura local de esta carpeta en ejecución.",
  },
  shell_not_stopped: {
    "pt-BR":
      "A leitura local desta pasta não respondeu ao pedido de encerrar. Ela termina sozinha em até 8 horas sem uso, ou quando o computador for reiniciado.",
    en: "The local reading of this folder did not answer the request to end. It ends by itself after up to 8 hours without use, or when the computer restarts.",
    "es-419":
      "La lectura local de esta carpeta no respondió al pedido de terminar. Termina sola tras un máximo de 8 horas sin uso, o cuando se reinicie la computadora.",
  },
  note_usage: {
    "pt-BR":
      'Uso: remotra note "<as palavras exatas da pessoa>" --when <quando> --title "<título em inglês>" [--about <endereço>]… [--origin "<origem>"] [--tag <tag>]… | remotra note done <id> [--by <endereço>] | remotra note drop <id> --reason "<motivo>" | remotra note list [--open] [--due] [--when <quando>]',
    en: `Usage: remotra note "<the person's exact words>" --when <when> --title "<English title>" [--about <address>]… [--origin "<origin>"] [--tag <tag>]… | remotra note done <id> [--by <address>] | remotra note drop <id> --reason "<reason>" | remotra note list [--open] [--due] [--when <when>]`,
    "es-419":
      'Uso: remotra note "<las palabras exactas de la persona>" --when <cuándo> --title "<título en inglés>" [--about <dirección>]… [--origin "<origen>"] [--tag <tag>]… | remotra note done <id> [--by <dirección>] | remotra note drop <id> --reason "<motivo>" | remotra note list [--open] [--due] [--when <cuándo>]',
  },
  note_no_project: {
    "pt-BR": "Esta pasta não é de um projeto do Remotra (sem remotra.json). Nada foi gravado.",
    en: "This folder is not a Remotra project (no remotra.json). Nothing was written.",
    "es-419": "Esta carpeta no es de un proyecto de Remotra (sin remotra.json). No se guardó nada.",
  },
  note_written: {
    "pt-BR": "Pendência {id} gravada em {path}, para {when}.",
    en: "Note {id} written to {path}, for {when}.",
    "es-419": "Pendiente {id} guardado en {path}, para {when}.",
  },
  note_when_invalid: {
    "pt-BR":
      "O --when «{when}» não é uma das quatro formas: uma data (2026-12-30), uma etapa (docs, design ou dev), um id ou endereço do grafo (SLC-09, brief#features) ou um marco em kebab-case (before-launch); em ASCII, até 120 caracteres. Nada foi gravado.",
    en: "The --when «{when}» is not one of the four forms: a date (2026-12-30), a stage (docs, design or dev), a graph id or address (SLC-09, brief#features) or a kebab-case milestone (before-launch); ASCII, up to 120 characters. Nothing was written.",
    "es-419":
      "El --when «{when}» no es una de las cuatro formas: una fecha (2026-12-30), una etapa (docs, design o dev), un id o dirección del grafo (SLC-09, brief#features) o un hito en kebab-case (before-launch); en ASCII, hasta 120 caracteres. No se guardó nada.",
  },
  note_title_missing: {
    "pt-BR":
      "A pendência pede --title: o título em inglês, numa linha, até 120 caracteres. Nada foi gravado.",
    en: "The note needs --title: the English title, on one line, up to 120 characters. Nothing was written.",
    "es-419":
      "El pendiente pide --title: el título en inglés, en una línea, hasta 120 caracteres. No se guardó nada.",
  },
  note_text_missing: {
    "pt-BR": "A pendência está sem texto: passe as palavras da pessoa, inteiras. Nada foi gravado.",
    en: "The note has no text: pass the person's words, in full. Nothing was written.",
    "es-419":
      "El pendiente no tiene texto: pasa las palabras de la persona, completas. No se guardó nada.",
  },
  note_tag_invalid: {
    "pt-BR": "A tag «{tag}» não está em kebab-case minúsculo, em inglês. Nada foi gravado.",
    en: "The tag «{tag}» is not lowercase kebab-case in English. Nothing was written.",
    "es-419":
      "La etiqueta «{tag}» no está en kebab-case en minúsculas, en inglés. No se guardó nada.",
  },
  note_about_invalid: {
    "pt-BR": "«{address}» não é um id nem um endereço id#chave do grafo. Nada foi gravado.",
    en: "«{address}» is not a graph id nor an id#key address. Nothing was written.",
    "es-419": "«{address}» no es un id ni una dirección id#clave del grafo. No se guardó nada.",
  },
  note_outside_project: {
    "pt-BR":
      "{path} é um link simbólico ou fica fora da pasta do projeto, e a pendência não é gravada ali. Use uma pasta de verdade dentro do projeto.",
    en: "{path} is a symbolic link or lies outside the project folder, and the note is not written there. Use a real folder inside the project.",
    "es-419":
      "{path} es un enlace simbólico o queda fuera de la carpeta del proyecto, y el pendiente no se guarda allí. Usa una carpeta real dentro del proyecto.",
  },
  note_option_unknown: {
    "pt-BR":
      "O remotra note não aceita {option} aqui. Nada foi gravado nem mudado; rode remotra note --help para ver as opções.",
    en: "remotra note does not take {option} here. Nothing was written or changed; run remotra note --help to see the options.",
    "es-419":
      "remotra note no acepta {option} aquí. No se guardó ni cambió nada; ejecuta remotra note --help para ver las opciones.",
  },
  note_busy: {
    "pt-BR": "Outro comando está mudando {path}. Nada mudou; rode o comando de novo.",
    en: "Another command is changing {path}. Nothing changed; run the command again.",
    "es-419": "Otro comando está cambiando {path}. No cambió nada; ejecuta el comando de nuevo.",
  },
  note_not_found: {
    "pt-BR":
      "A pendência {id} não existe em dossier/notes/. Rode remotra note list para ver os ids.",
    en: "Note {id} does not exist in dossier/notes/. Run remotra note list to see the ids.",
    "es-419":
      "El pendiente {id} no existe en dossier/notes/. Ejecuta remotra note list para ver los ids.",
  },
  note_write_unsupported: {
    "pt-BR":
      "{path} não tem o graph.note numa linha só, como o comando grava. Nada mudou; mude o estado à mão em graph.note.state, com closed_at.",
    en: "{path} does not have graph.note on a single line, as the command writes it. Nothing changed; change the state by hand in graph.note.state, with closed_at.",
    "es-419":
      "{path} no tiene graph.note en una sola línea, como lo escribe el comando. No cambió nada; cambia el estado a mano en graph.note.state, con closed_at.",
  },
  note_reason_missing: {
    "pt-BR": "O remotra note drop pede --reason, o motivo. Nada mudou.",
    en: "remotra note drop needs --reason, the reason. Nothing changed.",
    "es-419": "remotra note drop pide --reason, el motivo. No cambió nada.",
  },
  note_closed: {
    "pt-BR": "Pendência {id} fechada: {state}.",
    en: "Note {id} closed: {state}.",
    "es-419": "Pendiente {id} cerrado: {state}.",
  },
  note_unchanged: {
    "pt-BR": "A pendência {id} já estava fechada ({state}); nada mudou.",
    en: "Note {id} was already closed ({state}); nothing changed.",
    "es-419": "El pendiente {id} ya estaba cerrado ({state}); no cambió nada.",
  },
  note_list_empty: {
    "pt-BR": "Nenhuma pendência.",
    en: "No notes.",
    "es-419": "Ningún pendiente.",
  },
  note_list_total: {
    "pt-BR": "{open} pendência(s) em aberto.",
    en: "{open} open note(s).",
    "es-419": "{open} pendiente(s) abierto(s).",
  },
  note_list_unreadable: {
    "pt-BR":
      "{path} não pôde ser lido como pendência, e pode ser uma em aberto: o cabeçalho falta ou está quebrado, ou o arquivo ou a pasta não abre. Conserte-o e avise a pessoa.",
    en: "{path} could not be read as a note, and it may be an open one: its header is missing or broken, or the file or folder does not open. Fix it and tell the person.",
    "es-419":
      "{path} no se pudo leer como pendiente, y puede ser uno abierto: el encabezado falta o está roto, o el archivo o la carpeta no se abre. Arréglalo y avísale a la persona.",
  },
  note_not_a_note: {
    "pt-BR":
      "{path} não é uma pendência, mas está na pasta das pendências ou tem o nome de uma: as seções dele não vão ao Remotra e não podem ser citadas. Mude o arquivo para outra pasta, com outro nome se for o caso, e rode remotra sync de novo.",
    en: "{path} is not a note, but it is in the notes folder or has the name of one: its sections do not go to Remotra and cannot be cited. Move the file to another folder, with another name if that is the case, and run remotra sync again.",
    "es-419":
      "{path} no es un pendiente, pero está en la carpeta de los pendientes o tiene el nombre de uno: sus secciones no van al Remotra y no se pueden citar. Mueve el archivo a otra carpeta, con otro nombre si es el caso, y vuelve a ejecutar remotra sync.",
  },
  note_folder_refused: {
    "pt-BR":
      "O sistema recusou {path} ({code}). Nenhuma pendência mudou. Confira se a pasta existe e se você pode ler e gravar nela, e rode o comando de novo.",
    en: "The system refused {path} ({code}). No note changed. Check that the folder exists and that you can read and write in it, and run the command again.",
    "es-419":
      "El sistema rechazó {path} ({code}). No cambió ningún pendiente. Comprueba que la carpeta exista y que puedas leer y escribir en ella, y ejecuta el comando de nuevo.",
  },
  note_list_item: {
    "pt-BR": "{id} · {state} · {when} · {title} · {path}",
    en: "{id} · {state} · {when} · {title} · {path}",
    "es-419": "{id} · {state} · {when} · {title} · {path}",
  },
  note_list_item_due: {
    "pt-BR": "{id} · {state} · {when} (vencida) · {title} · {path}",
    en: "{id} · {state} · {when} (due) · {title} · {path}",
    "es-419": "{id} · {state} · {when} (vencido) · {title} · {path}",
  },
} as const satisfies Record<string, Record<Locale, string>>;

export type MessageKey = keyof typeof MESSAGES;

/** The state words of `remotra hooks status`, so the line reads in one language (the codes stay in `--json`). */
const STATE_WORDS: Record<Exclude<Locale, "en">, Record<string, string>> = {
  "pt-BR": { installed: "instalado", absent: "ausente", changed: "mudado à mão", outdated: "antigo", inactive: "inativo", active: "ativo", ok: "ok", missing: "ausente", cli_missing: "CLI ausente", inside_root: "dentro do projeto", tracked: "no Git", no_repository: "sem repositório", hooks_path_elsewhere: "core.hooksPath em outro lugar", foreign_hook: "hook alheio" }, // prettier-ignore
  "es-419": { installed: "instalado", absent: "ausente", changed: "cambiado a mano", outdated: "antiguo", inactive: "inactivo", active: "activo", ok: "ok", missing: "ausente", cli_missing: "CLI ausente", inside_root: "dentro del proyecto", tracked: "en Git", no_repository: "sin repositorio", hooks_path_elsewhere: "core.hooksPath en otro lugar", foreign_hook: "hook ajeno" }, // prettier-ignore
};

/** A state word of `remotra hooks status` in the language; English keeps the code. */
export const stateWord = (locale: Locale, state: string): string =>
  locale === "en" ? state : (STATE_WORDS[locale][state] ?? state);

/** The system language: `LC_ALL`, `LC_MESSAGES` and `LANG`, in that order; anything other than Portuguese or Spanish is English. */
export function pickLocale(env: Record<string, string | undefined>): Locale {
  const raw = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  const language = raw.toLowerCase().split(/[_.@-]/)[0];
  if (language === "pt") return "pt-BR";
  if (language === "es") return "es-419";
  return "en";
}

/** A locale tag of the project (`remotra.json`'s `authoring_locale`) as one of the product's languages, or null. */
export function localeOfTag(tag: unknown): Locale | null {
  if (typeof tag !== "string") return null;
  const language = tag.toLowerCase().split(/[_.@-]/)[0];
  return language === "pt"
    ? "pt-BR"
    : language === "es"
      ? "es-419"
      : language === "en"
        ? "en"
        : null;
}

export function format(
  locale: Locale,
  key: MessageKey,
  params: Record<string, string | number> = {},
): string {
  return MESSAGES[key][locale].replaceAll(/\{(\w+)\}/g, (_, name: string) =>
    String(params[name] ?? `{${name}}`),
  );
}

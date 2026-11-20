/* AppForge – languages and regional formats (#47).
   • t('English text', {vars}) translates what app users see (navigation, forms, reports, sign-in, portal) into the
     person's language: English, हिन्दी, Español, Français, Deutsch. Unknown text stays English. The builder stays English.
   • Each app has a region (App settings): locale for numbers, currency, date format. fmtMoney/fmtNumber/fmtDate use it.
   • tl(app, text) gives the builder's own translation of the app's labels (Build → Languages), if there is one.
   Loaded before the main script and independent of it. */
(function () {
  const LANGS = { en: 'English', hi: 'हिन्दी', es: 'Español', fr: 'Français', de: 'Deutsch' };
  // English → [hi, es, fr, de]
  const D = {
    'All apps': ['सभी ऐप', 'Todas las apps', 'Toutes les applis', 'Alle Apps'],
    'Your apps': ['आपके ऐप', 'Tus apps', 'Vos applis', 'Ihre Apps'],
    'Open': ['खोलें', 'Abrir', 'Ouvrir', 'Öffnen'],
    'Forms': ['फ़ॉर्म', 'Formularios', 'Formulaires', 'Formulare'],
    'Reports': ['रिपोर्ट', 'Informes', 'Rapports', 'Berichte'],
    'Pages': ['पेज', 'Páginas', 'Pages', 'Seiten'],
    'My approvals': ['मेरी स्वीकृतियाँ', 'Mis aprobaciones', 'Mes approbations', 'Meine Freigaben'],
    'My account': ['मेरा खाता', 'Mi cuenta', 'Mon compte', 'Mein Konto'],
    'Sign out': ['साइन आउट', 'Cerrar sesión', 'Se déconnecter', 'Abmelden'],
    'Sign in': ['साइन इन', 'Iniciar sesión', 'Se connecter', 'Anmelden'],
    'Sign in to continue.': ['जारी रखने के लिए साइन इन करें।', 'Inicia sesión para continuar.', 'Connectez-vous pour continuer.', 'Melden Sie sich an, um fortzufahren.'],
    'Email': ['ईमेल', 'Correo electrónico', 'E-mail', 'E-Mail'],
    'Password': ['पासवर्ड', 'Contraseña', 'Mot de passe', 'Passwort'],
    'Your name': ['आपका नाम', 'Tu nombre', 'Votre nom', 'Ihr Name'],
    'Forgot password?': ['पासवर्ड भूल गए?', '¿Olvidaste tu contraseña?', 'Mot de passe oublié ?', 'Passwort vergessen?'],
    'Create account': ['खाता बनाएँ', 'Crear cuenta', 'Créer un compte', 'Konto erstellen'],
    'Create your account': ['अपना खाता बनाएँ', 'Crea tu cuenta', 'Créez votre compte', 'Konto erstellen'],
    'Language': ['भाषा', 'Idioma', 'Langue', 'Sprache'],
    'Submit': ['जमा करें', 'Enviar', 'Envoyer', 'Absenden'],
    'Update': ['अपडेट करें', 'Actualizar', 'Mettre à jour', 'Aktualisieren'],
    'Reset': ['रीसेट', 'Restablecer', 'Réinitialiser', 'Zurücksetzen'],
    'Save': ['सहेजें', 'Guardar', 'Enregistrer', 'Speichern'],
    'Cancel': ['रद्द करें', 'Cancelar', 'Annuler', 'Abbrechen'],
    'Close': ['बंद करें', 'Cerrar', 'Fermer', 'Schließen'],
    'Edit': ['संपादित करें', 'Editar', 'Modifier', 'Bearbeiten'],
    'View': ['देखें', 'Ver', 'Voir', 'Ansehen'],
    'Copy': ['कॉपी', 'Copiar', 'Copier', 'Kopieren'],
    'Delete': ['हटाएँ', 'Eliminar', 'Supprimer', 'Löschen'],
    'History': ['इतिहास', 'Historial', 'Historique', 'Verlauf'],
    'Print': ['प्रिंट', 'Imprimir', 'Imprimer', 'Drucken'],
    'Search…': ['खोजें…', 'Buscar…', 'Rechercher…', 'Suchen…'],
    'Export CSV': ['CSV निर्यात', 'Exportar CSV', 'Exporter CSV', 'CSV exportieren'],
    'Import CSV': ['CSV आयात', 'Importar CSV', 'Importer CSV', 'CSV importieren'],
    '+ Add record': ['+ रिकॉर्ड जोड़ें', '+ Añadir registro', '+ Ajouter', '+ Datensatz hinzufügen'],
    'View records': ['रिकॉर्ड देखें', 'Ver registros', 'Voir les enregistrements', 'Datensätze ansehen'],
    'Add {form} record': ['{form} रिकॉर्ड जोड़ें', 'Añadir registro de {form}', 'Ajouter : {form}', '{form}: Datensatz hinzufügen'],
    'Edit {form} record': ['{form} रिकॉर्ड संपादित करें', 'Editar registro de {form}', 'Modifier : {form}', '{form}: Datensatz bearbeiten'],
    '{form} record': ['{form} रिकॉर्ड', 'Registro de {form}', 'Enregistrement : {form}', '{form}: Datensatz'],
    'Record added': ['रिकॉर्ड जोड़ा गया', 'Registro añadido', 'Enregistrement ajouté', 'Datensatz hinzugefügt'],
    'Record updated': ['रिकॉर्ड अपडेट हुआ', 'Registro actualizado', 'Enregistrement mis à jour', 'Datensatz aktualisiert'],
    'Record deleted': ['रिकॉर्ड हटाया गया', 'Registro eliminado', 'Enregistrement supprimé', 'Datensatz gelöscht'],
    'Delete this record?': ['यह रिकॉर्ड हटाएँ?', '¿Eliminar este registro?', 'Supprimer cet enregistrement ?', 'Diesen Datensatz löschen?'],
    'No records match.': ['कोई रिकॉर्ड नहीं मिला।', 'Ningún registro coincide.', 'Aucun enregistrement.', 'Keine passenden Datensätze.'],
    '{n} records': ['{n} रिकॉर्ड', '{n} registros', '{n} enregistrements', '{n} Datensätze'],
    '1 record': ['1 रिकॉर्ड', '1 registro', '1 enregistrement', '1 Datensatz'],
    'Total': ['कुल', 'Total', 'Total', 'Summe'],
    '(none)': ['(कोई नहीं)', '(ninguno)', '(aucun)', '(keine)'],
    'All': ['सभी', 'Todos', 'Tous', 'Alle'],
    'Clear filters': ['फ़िल्टर हटाएँ', 'Quitar filtros', 'Effacer les filtres', 'Filter löschen'],
    'Showing records where {c}': ['ये रिकॉर्ड दिखाए जा रहे हैं: {c}', 'Mostrando registros donde {c}', 'Enregistrements où {c}', 'Datensätze, bei denen {c}'],
    'All time': ['पूरा समय', 'Todo', 'Toute la période', 'Gesamter Zeitraum'],
    'Today': ['आज', 'Hoy', 'Aujourd’hui', 'Heute'],
    'This week': ['इस सप्ताह', 'Esta semana', 'Cette semaine', 'Diese Woche'],
    'This month': ['इस महीने', 'Este mes', 'Ce mois-ci', 'Dieser Monat'],
    'Last month': ['पिछले महीने', 'Mes pasado', 'Le mois dernier', 'Letzter Monat'],
    'Last 30 days': ['पिछले 30 दिन', 'Últimos 30 días', '30 derniers jours', 'Letzte 30 Tage'],
    'Last 90 days': ['पिछले 90 दिन', 'Últimos 90 días', '90 derniers jours', 'Letzte 90 Tage'],
    'This year': ['इस वर्ष', 'Este año', 'Cette année', 'Dieses Jahr'],
    'Yes': ['हाँ', 'Sí', 'Oui', 'Ja'],
    'No': ['नहीं', 'No', 'Non', 'Nein'],
    'Loading…': ['लोड हो रहा है…', 'Cargando…', 'Chargement…', 'Wird geladen…'],
    'Page {p} of {n}': ['पेज {p} / {n}', 'Página {p} de {n}', 'Page {p} sur {n}', 'Seite {p} von {n}'],
    '‹ Prev': ['‹ पिछला', '‹ Anterior', '‹ Précédent', '‹ Zurück'],
    'Next ›': ['अगला ›', 'Siguiente ›', 'Suivant ›', 'Weiter ›'],
    '{from}–{to} of {n} records': ['{n} में से {from}–{to} रिकॉर्ड', '{from}–{to} de {n} registros', '{from}–{to} sur {n}', '{from}–{to} von {n} Datensätzen'],
    'You can’t add records to this form.': ['आप इस फ़ॉर्म में रिकॉर्ड नहीं जोड़ सकते।', 'No puedes añadir registros a este formulario.', 'Vous ne pouvez pas ajouter d’enregistrements.', 'Sie können hier keine Datensätze hinzufügen.'],
    'This form has no fields yet.': ['इस फ़ॉर्म में अभी कोई फ़ील्ड नहीं है।', 'Este formulario aún no tiene campos.', 'Ce formulaire n’a pas encore de champs.', 'Dieses Formular hat noch keine Felder.'],
    'No apps have been shared with you yet. Ask an admin for access.': ['अभी तक आपके साथ कोई ऐप साझा नहीं किया गया है। किसी व्यवस्थापक से पहुँच माँगें।', 'Aún no se ha compartido ninguna app contigo. Pide acceso a un administrador.', 'Aucune appli ne vous a encore été partagée. Demandez l’accès à un administrateur.', 'Noch keine Apps freigegeben. Bitten Sie einen Administrator um Zugriff.'],
    '{n} forms · {r} reports': ['{n} फ़ॉर्म · {r} रिपोर्ट', '{n} formularios · {r} informes', '{n} formulaires · {r} rapports', '{n} Formulare · {r} Berichte'],
    'Change password': ['पासवर्ड बदलें', 'Cambiar contraseña', 'Changer le mot de passe', 'Passwort ändern'],
    'Current password': ['वर्तमान पासवर्ड', 'Contraseña actual', 'Mot de passe actuel', 'Aktuelles Passwort'],
    'New password': ['नया पासवर्ड', 'Nueva contraseña', 'Nouveau mot de passe', 'Neues Passwort'],
    'Update password': ['पासवर्ड अपडेट करें', 'Actualizar contraseña', 'Mettre à jour', 'Passwort aktualisieren'],
    'Waiting for you ({n})': ['आपकी प्रतीक्षा में ({n})', 'Esperándote ({n})', 'En attente de vous ({n})', 'Wartet auf Sie ({n})'],
    'Approve': ['स्वीकृत करें', 'Aprobar', 'Approuver', 'Genehmigen'],
    'Reject': ['अस्वीकार करें', 'Rechazar', 'Rejeter', 'Ablehnen'],
    'Nothing waiting for you.': ['आपके लिए कुछ भी प्रतीक्षा में नहीं है।', 'Nada pendiente.', 'Rien en attente.', 'Nichts ausstehend.'],
    'Refresh': ['रीफ़्रेश', 'Actualizar', 'Actualiser', 'Aktualisieren'],
    'Upload': ['अपलोड', 'Subir', 'Téléverser', 'Hochladen'],
    'Remove': ['हटाएँ', 'Quitar', 'Retirer', 'Entfernen'],
    'No file': ['कोई फ़ाइल नहीं', 'Sin archivo', 'Aucun fichier', 'Keine Datei'],
    '+ Add row': ['+ पंक्ति जोड़ें', '+ Añadir fila', '+ Ajouter une ligne', '+ Zeile hinzufügen'],
    'Clear': ['साफ़ करें', 'Borrar', 'Effacer', 'Leeren'],
    'Sign again': ['फिर से हस्ताक्षर करें', 'Firmar de nuevo', 'Signer à nouveau', 'Neu unterschreiben'],
    'Sign with a mouse, pen or finger': ['माउस, पेन या उंगली से हस्ताक्षर करें', 'Firma con el ratón, un lápiz o el dedo', 'Signez avec la souris, un stylet ou le doigt', 'Mit Maus, Stift oder Finger unterschreiben'],
    'Street address': ['पता', 'Dirección', 'Adresse', 'Straße und Hausnummer'],
    'City': ['शहर', 'Ciudad', 'Ville', 'Stadt'],
    'State / region': ['राज्य / क्षेत्र', 'Estado / región', 'État / région', 'Bundesland / Region'],
    'Postal code': ['पिन कोड', 'Código postal', 'Code postal', 'Postleitzahl'],
    'Country': ['देश', 'País', 'Pays', 'Land'],
    'Previous month': ['पिछला महीना', 'Mes anterior', 'Mois précédent', 'Vorheriger Monat'],
    'Next month': ['अगला महीना', 'Mes siguiente', 'Mois suivant', 'Nächster Monat'],
    '+{n} more': ['+{n} और', '+{n} más', '+{n} de plus', '+{n} weitere'],
    'Submitted – thank you!': ['जमा हो गया – धन्यवाद!', 'Enviado. ¡Gracias!', 'Envoyé – merci !', 'Gesendet – danke!'],
    'You have no records here yet.': ['यहाँ अभी आपका कोई रिकॉर्ड नहीं है।', 'Aún no tienes registros aquí.', 'Vous n’avez encore aucun enregistrement ici.', 'Sie haben hier noch keine Datensätze.'],
    'Submitted': ['जमा किया', 'Enviado', 'Envoyé', 'Gesendet'],
    'Status': ['स्थिति', 'Estado', 'Statut', 'Status'],
    'Saved': ['सहेजा गया', 'Guardado', 'Enregistré', 'Gespeichert'],
    'Notifications': ['सूचनाएँ', 'Notificaciones', 'Notifications', 'Benachrichtigungen'],
    'Mark all as read': ['सभी को पढ़ा हुआ चिह्नित करें', 'Marcar todo como leído', 'Tout marquer comme lu', 'Alle als gelesen markieren'],
    'No notifications yet.': ['अभी कोई सूचना नहीं।', 'Aún no hay notificaciones.', 'Aucune notification pour l’instant.', 'Noch keine Benachrichtigungen.'],
    'Push notifications on this device': ['इस डिवाइस पर पुश सूचनाएँ', 'Notificaciones push en este dispositivo', 'Notifications push sur cet appareil', 'Push-Benachrichtigungen auf diesem Gerät'],
    'Turn on': ['चालू करें', 'Activar', 'Activer', 'Einschalten'],
    'Open menu': ['मेनू खोलें', 'Abrir menú', 'Ouvrir le menu', 'Menü öffnen'],
    'Close menu': ['मेनू बंद करें', 'Cerrar menú', 'Fermer le menu', 'Menü schließen'],
    'Wrong email or password': ['गलत ईमेल या पासवर्ड', 'Correo o contraseña incorrectos', 'E-mail ou mot de passe incorrect', 'E-Mail oder Passwort falsch'],
    '{label} is mandatory': ['{label} आवश्यक है', '{label} es obligatorio', '{label} est obligatoire', '{label} ist erforderlich'],
    'Enter a valid email for {label}': ['{label} के लिए मान्य ईमेल दर्ज करें', 'Introduce un correo válido en {label}', 'Saisissez un e-mail valide pour {label}', 'Gültige E-Mail für {label} eingeben'],
  };
  const IDX = { hi: 0, es: 1, fr: 2, de: 3 };
  const get = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  let lang = get('appforge.lang') || '';
  if (!LANGS[lang]) { const nav = (navigator.language || 'en').slice(0, 2); lang = LANGS[nav] ? nav : 'en'; }
  function t(s, vars) {
    const row = lang !== 'en' && D[s];
    let out = row ? row[IDX[lang]] || s : s;
    if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    return out;
  }
  function setLang(code, remember = true) {
    if (!LANGS[code]) return;
    lang = code; document.documentElement.lang = code;
    if (remember) try { localStorage.setItem('appforge.lang', code); } catch {}
  }
  setLang(lang, false);

  // ---------- regional formats (per app) ----------
  const DEFAULT = { locale: '', currency: 'INR', dateFormat: 'iso' };   // what AppForge always showed ('' = the browser's locale)
  const region = (a) => ({ ...DEFAULT, ...((a && a.region) || {}) });
  const nf = new Map();
  const numFmt = (locale, opts) => { const k = locale + JSON.stringify(opts); if (!nf.has(k)) { try { nf.set(k, new Intl.NumberFormat(locale || undefined, opts)); } catch { nf.set(k, new Intl.NumberFormat(undefined, opts)); } } return nf.get(k); };
  function fmtMoney(v, a) { const r = region(a), n = Number(v); if (!Number.isFinite(n)) return String(v ?? ''); try { return numFmt(r.locale, { style: 'currency', currency: r.currency }).format(n); } catch { return n.toFixed(2); } }
  function fmtNumber(v, a, opts = { maximumFractionDigits: 2 }) { const n = Number(v); return Number.isFinite(n) ? numFmt(region(a).locale, opts).format(n) : String(v ?? ''); }
  const DATE_FORMATS = { iso: 'YYYY-MM-DD', dmy: 'DD/MM/YYYY', mdy: 'MM/DD/YYYY', dmy_dot: 'DD.MM.YYYY', long: 'Long (20 Nov 2026)', locale: 'The locale’s usual format' };
  function fmtDate(v, a) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v ?? '')); if (!m) return String(v ?? '');
    const [, Y, M, Dd] = m, r = region(a);
    switch (r.dateFormat) {
      case 'dmy': return `${Dd}/${M}/${Y}`; case 'mdy': return `${M}/${Dd}/${Y}`; case 'dmy_dot': return `${Dd}.${M}.${Y}`;
      case 'long': return new Date(+Y, +M - 1, +Dd).toLocaleDateString(r.locale || undefined, { day: 'numeric', month: 'short', year: 'numeric' });
      case 'locale': return new Date(+Y, +M - 1, +Dd).toLocaleDateString(r.locale || undefined);
    }
    return `${Y}-${M}-${Dd}`;
  }
  function fmtDateTime(v, a) { const s = String(v ?? ''); const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(s); return m ? `${fmtDate(m[1], a)} ${m[2]}` : s; }
  // The builder's translation of one of the app's own texts (form names, field labels, choices…), for this language.
  const tl = (a, s) => (s == null ? s : (lang !== 'en' && a?.translations?.[lang]?.[s]) || s);

  Object.assign(window, { t, tl, setLang, fmtMoney, fmtNumber, fmtDate, fmtDateTime, appRegion: region, I18N: { LANGS, DATE_FORMATS, get lang() { return lang; }, dictionary: D } });
})();

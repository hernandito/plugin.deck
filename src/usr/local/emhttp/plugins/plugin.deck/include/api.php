<?php
/* Plugin Deck - read-only data for the page.
 *
 *   api.php?action=list            every installed plugin, as JSON
 *   api.php?action=changes&plg=X   the full changelog of plugin file X.plg
 *
 * Reads .plg files directly (fast; no process per attribute), Unraid's own update-check
 * results in /tmp/plugins, and a small cached index of Community Applications' catalog. */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

const PDK_CACHE   = '/run/plugin.deck';      // root-only (see prepare_cache); not the shared /tmp
const CA_CATALOG  = '/tmp/community.applications/tempFiles/templates_new.json';
// CA always writes this small list too (every plugin's address and support link, plain JSON) for
// other tools; used when the full catalog can't be read.
const CA_PLUGINS  = '/tmp/community.applications/tempFiles/templates.json';
const EMHTTP      = '/usr/local/emhttp';
const FORUM_RE    = '#^https?://(forums\.unraid\.net|(www\.|forums\.)?lime-technology\.com)/#i';

function out($data, $code = 200) { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE); exit; }

// Only http(s) addresses become links; anything else (javascript:, data:, ...) is dropped.
function http_url($s) { return (is_string($s) && preg_match('#^https?://#i', $s)) ? $s : null; }

// The cache folder: in /run (root's own), created 0700, and refused if it is anything else
// (a symlink, another owner, open permissions), so nobody else can plant or swap its files.
function prepare_cache() {
  if (!is_dir(PDK_CACHE)) @mkdir(PDK_CACHE, 0700);
  clearstatcache(true, PDK_CACHE);
  if (is_link(PDK_CACHE) || !is_dir(PDK_CACHE) || fileowner(PDK_CACHE) !== 0 || (fileperms(PDK_CACHE) & 0777) !== 0700)
    out(['error' => 'Unsafe cache directory ' . PDK_CACHE], 500);
}

// Write a cache file through a temporary file and a rename: a symlink planted at the
// path is replaced, never followed.
function write_cache($path, $data) {
  $tmp = tempnam(PDK_CACHE, '.cache-');
  if ($tmp === false) return;
  if (file_put_contents($tmp, $data) === false || !rename($tmp, $path)) @unlink($tmp);
}

/* ---------- .plg reading ---------- */

// Reads .plg files nobody has reviewed (update candidates in /tmp/plugins, old ones on the
// flash), so external entities must never be expanded: no LIBXML_NOENT, which would let a
// .plg pull any local file (as root) into its fields. The .plg's own entities (&name;,
// &version;...) still resolve, as in Unraid's own plugin manager.
function read_plg($file) {
  $xml = @simplexml_load_file($file, 'SimpleXMLElement', LIBXML_NOCDATA | LIBXML_NONET | LIBXML_NOWARNING | LIBXML_NOERROR);
  if (!$xml) return null;
  $a = [];
  foreach ($xml->attributes() as $k => $v) $a[strtolower($k)] = trim((string)$v);
  $a['changes'] = isset($xml->CHANGES) ? trim((string)$xml->CHANGES) : '';
  $rm = '';
  foreach ($xml->FILE as $f) {
    if (stripos((string)$f['Method'], 'remove') !== false && isset($f->INLINE)) $rm .= trim((string)$f->INLINE) . "\n";
  }
  $a['remove'] = trim($rm);
  return $a;
}

/* ---------- icon: same search order as Unraid's own Plugins page ---------- */

function glyph_map() {
  $cache = PDK_CACHE . '/glyphs.json';
  if (is_file($cache)) return json_decode(file_get_contents($cache), true) ?: [];
  $map = [];
  foreach (glob(EMHTTP . '/webGui/styles/*.css') as $css) {
    $txt = @file_get_contents($css);
    if (!preg_match_all('/([^{}]+)\{[^{}]*?content:\s*["\']\\\\([0-9a-fA-F]{3,5})["\']/', $txt, $m, PREG_SET_ORDER)) continue;
    foreach ($m as $r) {
      foreach (explode(',', $r[1]) as $sel) {
        if (preg_match('/\.((?:fa|icon)-[a-z0-9-]+):+before/i', trim($sel), $s)) $map[$s[1]] ??= strtolower($r[2]);
      }
    }
  }
  write_cache($cache, json_encode($map));
  return $map;
}

function resolve_icon($name, $icon) {
  if ($icon && substr($icon, -4) === '.png') {
    foreach (["plugins/$name/images/$icon", "plugins/$name/$icon"] as $rel) if (is_file(EMHTTP . "/$rel")) return ['img' => "/$rel"];
    return ['img' => '/plugins/dynamix.plugin.manager/images/dynamix.plugin.manager.png'];
  }
  if ($icon) {
    $font = substr($icon, 0, 5) === 'icon-' ? 'unraid' : 'fa';
    $cls = $font === 'fa' && substr($icon, 0, 3) !== 'fa-' ? "fa-$icon" : $icon;
    $code = glyph_map()[$cls] ?? null;
    if ($code) return ['font' => $font, 'code' => $code];
  }
  $image = preg_split('/[._\- ]/', $name)[0];
  foreach (["plugins/$name/images/$name.png", "plugins/$name/$name.png", "plugins/$name/images/$image.png", "plugins/$name/$image.png"] as $rel) {
    if (is_file(EMHTTP . "/$rel")) return ['img' => "/$rel"];
  }
  return ['img' => '/plugins/dynamix.plugin.manager/images/dynamix.plugin.manager.png'];
}

/* ---------- Community Applications: small index of plugin entries, rebuilt when CA refreshes ---------- */

function norm_url($u) {
  $u = strtolower(trim((string)$u));
  $u = str_replace('.cdn', '', preg_replace('#^https?://#', '', $u));
  $u = str_replace(['github.com/', '/raw/', '/blob/', '/refs/heads/'], ['raw.githubusercontent.com/', '/', '/', '/'], $u);
  return $u;
}

// Who publishes an address: the account on GitHub (or GitLab, Codeberg, Bitbucket), else the site.
// Two addresses with the same owner are the same publisher (a moved or renamed repo); different
// owners mean a fork, someone else's copy of the plugin.
function url_owner($u) {
  $n = norm_url($u);
  if (preg_match('#^(raw\.githubusercontent\.com|gitlab\.com|codeberg\.org|bitbucket\.org)/([^/]+)/#', $n, $m)) return $m[2];
  return explode('/', $n)[0];
}

// CA's catalog, indexed by .plg file name. null while CA has no list (it is rebuilt the first time
// the Apps page is opened after CA is installed or updated): then nothing is said about CA at all.
function ca_index() {
  $src = is_file(CA_CATALOG) ? CA_CATALOG : (is_file(CA_PLUGINS) ? CA_PLUGINS : null);
  if (!$src) return null;
  $cache = PDK_CACHE . '/ca-index-3.json';   // bump the number when the kept fields change
  $stamp = $src . ':' . filemtime($src);
  if (is_file($cache)) {
    $idx = json_decode(file_get_contents($cache), true);
    if (($idx['_stamp'] ?? '') === $stamp) return $idx;
  }
  ini_set('memory_limit', '512M');
  $raw = file_get_contents($src);
  // CA writes its catalog serialized, or as JSON (a CA setting); another plugin's file: arrays only.
  $all = @unserialize($raw, ['allowed_classes' => false]);
  if (!is_array($all)) $all = json_decode($raw, true);
  unset($raw);
  if (!is_array($all) && $src === CA_CATALOG && is_file(CA_PLUGINS)) $all = json_decode(file_get_contents(CA_PLUGINS), true);
  if (!is_array($all) || !$all) return null;
  $keep = ['Name','PluginURL','Support','Project','Overview','CategoryList','License','Licence','downloads','FirstSeen','MinVer','MaxVer',
           'Requires','RecommendedReason','RecommendedWho','Screenshot','Video','DonateLink','DonateText','ModeratorComment','CAComment',
           'Deprecated','Blacklist','Beta','LTOfficial','Icon','pluginVersion','Author'];
  $idx = ['_stamp' => $stamp, 'byFile' => []];
  foreach ($all as $a) {
    // templates.json lists only plugins and has no "Plugin" flag.
    if (!is_array($a) || empty($a['PluginURL']) || (isset($a['Name']) && empty($a['Plugin']))) continue;
    $e = [];
    foreach ($keep as $k) if (isset($a[$k]) && $a[$k] !== '' && $a[$k] !== false && $a[$k] !== []) $e[$k] = $a[$k];
    if (is_array($e['RecommendedReason'] ?? null)) $e['RecommendedReason'] = $e['RecommendedReason']['en_US'] ?? reset($e['RecommendedReason']);
    $e['_url'] = norm_url($a['PluginURL']);
    $idx['byFile'][strtolower(basename($a['PluginURL']))][] = $e;
  }
  unset($all);
  write_cache($cache, json_encode($idx, JSON_INVALID_UTF8_SUBSTITUTE));
  return $idx;
}

/* ---------- helpers ---------- */

function github_repo($url) {
  if (!$url) return null;
  if (preg_match('#^https?://raw\.githubusercontent\.com/([^/]+)/([^/]+)/#i', $url, $m) ||
      preg_match('#^https?://github\.com/([^/]+)/([^/?\#]+)#i', $url, $m)) {
    return 'https://github.com/' . $m[1] . '/' . preg_replace('/\.git$/', '', $m[2]);
  }
  return null;
}

function dir_size($dir) {
  $bytes = 0; $files = 0;
  try {
    $it = new RecursiveIteratorIterator(new RecursiveDirectoryIterator($dir, FilesystemIterator::SKIP_DOTS));
    foreach ($it as $f) { if ($f->isFile()) { $bytes += $f->getSize(); $files++; } }
  } catch (Exception $e) {}
  return [$files, $bytes];
}

function readme_title_text($name) {
  $f = EMHTTP . "/plugins/$name/README.md";
  if (!is_file($f)) return [null, null];
  $t = trim(file_get_contents($f, false, null, 0, 4000));
  $title = preg_match('/^\s*\*\*(.+?)\*\*/', $t, $m) ? trim($m[1]) : null;
  $text = trim(preg_replace('/^\s*\*\*.+?\*\*\s*/', '', $t, 1));
  return [$title, $text ?: null];
}

/* ---------- update check for one plugin ---------- */

// Unraid 7.4.0 added a single-plugin check to its own page (ShowPlugins.php?one=NAME). Older
// versions ignore that parameter and check every plugin instead, so there Plugin Deck runs the same
// per-plugin step Unraid's page runs inside that loop: "plugin check FILE.plg" (check_plugin()).
const SHOWPLUGINS = EMHTTP . '/plugins/dynamix.plugin.manager/include/ShowPlugins.php';
function unraid_has_one_check() {
  static $has = null;
  return $has ??= (bool)preg_match("/_GET\s*,\s*'one'/", (string)@file_get_contents(SHOWPLUGINS));
}

/* ---------- one plugin ---------- */

function plugin_info($link, $ca, $unraid) {
  $file = @readlink($link);
  if ($file === false || !is_file($file)) return null;
  $p = read_plg($file);
  if (!$p) return null;
  $base = basename($file, '.plg');
  $name = $p['name'] ?? $base;
  if ($name === 'unRAIDServer') return null;
  $ver = $p['version'] ?? '';
  $url = $p['pluginurl'] ?? '';

  // Unraid's own update-check result (written by the stock page's check, or by ours later)
  $status = 'unchecked'; $latest = null; $checked = null; $min = null; $max = null;
  if ($url) {
    $tmp = '/tmp/plugins/' . basename($url);
    if (is_file($tmp) && ($q = read_plg($tmp))) {
      $latest = $q['version'] ?? null;
      // filectime, as Unraid's own page uses: the downloader keeps the server's date as the file's
      // modification time (a GitHub release can be weeks old), but ctime is when Tower wrote it.
      clearstatcache(true, $tmp);
      $checked = filectime($tmp);
      $min = $q['min'] ?? null; $max = $q['max'] ?? null;
      $cmp = strcmp((string)$latest, $ver);
      if ($cmp > 0) {
        $status = (($min && version_compare($min, $unraid, '>')) || ($max && version_compare($max, $unraid, '<'))) ? 'incompatible' : 'upgrade';
      } elseif ($cmp < 0) {
        $status = 'local';
      } else {
        $status = $checked > time() - 86400 ? 'ok' : 'stale';
      }
    }
  } else {
    $status = 'nourl';
  }

  // Community Applications
  // 'unknown' while CA has no list: not the same as "not listed".
  $caState = $ca ? 'none' : 'unknown'; $caEntry = null; $caOther = null;
  if ($ca) {
    $cands = $ca['byFile'][strtolower(basename($url ?: "$base.plg"))] ?? [];
    foreach ($cands as $c) if ($url && $c['_url'] === norm_url($url)) { $caEntry = $c; $caState = 'ca'; break; }
    if (!$caEntry && $cands) {
      // CA lists a plugin of the same file name from another address. From the same owner, it
      // moved (a renamed repo, a new branch): offer the switch. From another owner, the installed
      // one is a fork: say so calmly, and keep the original's CA details off this one's card.
      $own = $url ? url_owner($url) : null;
      $same = array_values(array_filter($cands, fn($c) => $own !== null && url_owner($c['_url']) === $own));
      $pool = $same ?: $cands;
      foreach ($pool as $c) if (empty($c['Deprecated'])) { $caOther = $c; break; }
      $caOther = $caOther ?: $pool[0];
      if ($same || !$url) { $caEntry = $caOther; $caState = 'moved'; }
      else $caState = 'fork';
    }
  }

  // Links
  $support = $p['support'] ?? '';
  $caSupport = $caEntry['Support'] ?? '';
  $forum = preg_match(FORUM_RE, $support) ? $support : (preg_match(FORUM_RE, $caSupport) ? $caSupport : null);
  $repo = github_repo($url) ?: github_repo($support) ?: github_repo($caEntry['Project'] ?? '') ?: github_repo($p['project'] ?? '');
  $issues = null;
  // Links come from other plugins' files and CA listings: only real http(s) addresses, and the
  // issues link only when it truly is on github.com (anchored: "javascript:...//github.com/a/b/issues" is not).
  foreach ([$support, $caSupport] as $s) if (preg_match('#^https?://github\.com/[^/]+/[^/]+/issues#i', $s)) { $issues = $s; break; }
  $other = (!$forum && !$repo && http_url($support) && !preg_match('#github\.com#i', $support)) ? $support : null;

  // About
  [$rTitle, $rText] = readme_title_text($name);
  $about = null;
  if ($caEntry && !empty($caEntry['Overview'])) {
    $about = ['text' => trim(preg_replace('/\[\/?[a-z]+[^\]]*\]/i', '', html_entity_decode($caEntry['Overview'], ENT_QUOTES))), 'from' => 'Community Applications'];
  } elseif ($rText) {
    $about = ['text' => $rText, 'from' => 'readme'];
  }

  // Remove: what this plugin's own uninstall step does
  $flash = "/boot/config/plugins/$name";
  [$nf, $nb] = is_dir($flash) ? dir_size($flash) : [0, 0];
  $rm = $p['remove'];
  $q = preg_quote($flash, '#');
  // The whole folder goes when a recursive rm (-r, -rf, -fr, -f -r...) names it as any of its
  // arguments: often the plugin's program folder comes first, the flash folder second.
  $deletes = false;
  foreach (preg_split('/\R/', $rm) as $line) {
    if (!preg_match('#\brm\s+(?:-\w*\s+)*-\w*[rR]#', $line)) continue;
    if (preg_match("#(^|[\s\"'])$q/?(\*)?[\"']?(\s|$|;|&|\|)#", $line)) { $deletes = true; break; }
  }
  // Deletes only some files inside it (packages, markers): settings survive.
  $some = !$deletes && preg_match_all("#^\s*rm\s+[^\n]*$q/\S+#mi", $rm, $sm) ? array_values(array_unique(array_map(fn($l) => trim(preg_replace('/\s+(2>.*|\|\|.*|\\\\)$/', '', $l)), $sm[0]))) : [];

  $first = (int)($caEntry['FirstSeen'] ?? 0);
  return [
    'id' => $base, 'file' => basename($file), 'name' => $name, 'link' => basename($link, '.plg'),
    'title' => $rTitle ?: ($caEntry['Name'] ?? null) ?: $name,
    'author' => $p['author'] ?? '', 'version' => $ver, 'latest' => $latest, 'status' => $status, 'checked' => $checked,
    'launch' => isset($p['launch']) ? ltrim($p['launch'], '/') : null,
    'icon' => resolve_icon($name, $p['icon'] ?? ''),
    'links' => ['forum' => $forum, 'forumFromCA' => $forum && $forum !== $support, 'repo' => $repo, 'issues' => $issues, 'other' => $other],
    // For a fork, "new..." describe the original that CA lists (shown for information only).
    'ca' => ['state' => $caState, 'url' => $caOther ? ($caOther['PluginURL'] ?? null) : null, 'installedFrom' => $url,
             'owner' => $url ? url_owner($url) : null,
             'newVersion' => $caOther ? ($caOther['pluginVersion'] ?? null) : null,
             'newAuthor' => $caOther ? ($caOther['Author'] ?? ($caOther['PluginAuthor'] ?? null)) : null,
             'newName' => $caOther ? ($caOther['Name'] ?? null) : null,
             'newDeprecated' => $caOther && !empty($caOther['Deprecated'])],
    'about' => $about,
    'facts' => $caEntry ? [
      'downloads' => isset($caEntry['downloads']) ? (int)$caEntry['downloads'] : null,
      'firstSeen' => $first > 100000 ? $first : null,
      'minVer' => $caEntry['MinVer'] ?? ($p['min'] ?? null), 'maxVer' => $caEntry['MaxVer'] ?? null,
      'requires' => $caEntry['Requires'] ?? null, 'license' => $caEntry['License'] ?? ($caEntry['Licence'] ?? null),
      'official' => !empty($caEntry['LTOfficial']), 'categories' => array_values(array_filter((array)($caEntry['CategoryList'] ?? []), fn($c) => $c !== 'Plugins')),
      'recReason' => $caEntry['RecommendedReason'] ?? null, 'recWho' => $caEntry['RecommendedWho'] ?? null,
      'donate' => http_url($caEntry['DonateLink'] ?? null), 'video' => http_url($caEntry['Video'] ?? null),
      'screenshots' => array_values((array)($caEntry['Screenshot'] ?? [])),
    ] : ['minVer' => $p['min'] ?? null],
    'warnings' => array_values(array_filter([
      // A moved plugin whose new listing is deprecated is explained in the "moved" note instead.
      (!empty($caEntry['Deprecated']) && $caState !== 'moved') ? ['bad', 'Deprecated in Community Applications', 'CA no longer recommends installing it. Look for a replacement in Apps.'] : null,
      !empty($caEntry['ModeratorComment']) ? ['bad', 'Moderator note', html_entity_decode($caEntry['ModeratorComment'], ENT_QUOTES)] : null,
      !empty($caEntry['CAComment']) ? ['warn', 'Note from CA', html_entity_decode($caEntry['CAComment'], ENT_QUOTES)] : null,
      (!empty($caEntry['Beta']) && empty($caEntry['ModeratorComment'])) ? ['warn', 'Beta', 'The author marks this plugin as beta.'] : null,
    ])),
    'remove' => [
      'hasScript' => $rm !== '', 'deletesFlash' => $deletes, 'deletesSome' => count($some), 'flashDir' => is_dir($flash) ? $flash : null,
      'files' => $nf, 'bytes' => $nb, 'appdata' => (bool)preg_match('#/mnt/(user|cache)/appdata#', $rm), 'code' => mb_substr($rm, 0, 4000),
    ],
    'changeCount' => preg_match_all('/^\s*#{1,4}\s*v?\d/mi', $p['changes']),   // headings that look like versions
  ];
}

/* ---------- actions ---------- */

prepare_cache();
$action = $_GET['action'] ?? 'list';

if ($action === 'list') {
  $unraid = parse_ini_file('/etc/unraid-version')['version'] ?? '';
  $ca = ca_index();
  $list = [];
  foreach (glob('/var/log/plugins/*.plg') as $link) {
    if (!is_link($link)) continue;
    if ($info = plugin_info($link, $ca, $unraid)) $list[] = $info;
  }
  usort($list, fn($a, $b) => strcasecmp($a['title'], $b['title']));
  out([
    'unraid' => $unraid,
    'plugins' => $list,
    'caAvailable' => (bool)$ca,
    // CA installed, so its list can be reloaded from here (CA empties it every time CA itself is updated)
    'caInstalled' => is_file(EMHTTP . '/plugins/community.applications/include/exec.php'),
    'oneCheck' => unraid_has_one_check(),
    'errors' => array_map('basename', glob('/boot/config/plugins-error/*.plg') ?: []),
    'stale' => array_map('basename', glob('/boot/config/plugins-stale/*.plg') ?: []),
  ]);
}

// One plugin again, after its update check or upgrade. Gone (removed) -> {"plugin":null}.
if ($action === 'one') {
  $link = basename((string)($_GET['link'] ?? ''));
  if (!preg_match('/^[A-Za-z0-9._ -]+$/', $link)) out(['error' => 'Bad plugin name'], 400);
  $path = "/var/log/plugins/$link.plg";
  $unraid = parse_ini_file('/etc/unraid-version')['version'] ?? '';
  out(['plugin' => is_link($path) ? plugin_info($path, ca_index(), $unraid) : null]);
}

// Update check of one plugin, for Unraid versions without ShowPlugins.php?one= (see above).
// POST, so Unraid checks csrf_token first. Answers like action=one, with the fresh result.
if ($action === 'check') {
  if ($_SERVER['REQUEST_METHOD'] !== 'POST') out(['error' => 'POST only'], 405);
  $link = basename((string)($_POST['link'] ?? ''));
  if (!preg_match('/^[A-Za-z0-9._ -]+$/', $link)) out(['error' => 'Bad plugin name'], 400);
  $path = "/var/log/plugins/$link.plg";
  if (!is_link($path) || ($file = @readlink($path)) === false) out(['plugin' => null]);
  // One check at a time: before 7.4.0 the update check's validation step writes one shared temp file
  // (/tmp/validate-plugin.tmp), so two checks running together could spoil each other's result.
  // Waits at most 10 s for a running check and gives each check 30 s, so a slow or hung plugin address
  // never holds web server workers: the page shows "Check failed" for that plugin and moves on.
  // 'e' (close-on-exec): "plugin check", its hook scripts and anything they leave running do not inherit the lock.
  // Output goes to /dev/null: a process a hook script leaves running would keep exec() waiting on its pipe, past the 30 s.
  $lock = @fopen(PDK_CACHE . '/check.lock', 'ce');
  if (!$lock) out(['error' => 'Could not open the update check lock'], 500);
  $until = microtime(true) + 10;
  while (!flock($lock, LOCK_EX | LOCK_NB)) {
    if (microtime(true) > $until) out(['error' => 'Another update check is still running', 'busy' => true], 503);
    usleep(200000);
  }
  exec('timeout -k 5 30 ' . EMHTTP . '/plugins/dynamix.plugin.manager/scripts/plugin check ' . escapeshellarg(basename($file)) . ' >/dev/null 2>&1', $o, $rc);
  $unraid = parse_ini_file('/etc/unraid-version')['version'] ?? '';
  out(['plugin' => plugin_info($path, ca_index(), $unraid), 'rc' => $rc]);
}

// Plugin Deck's own settings, kept on the flash drive so they survive reboots and follow every browser.
const PDK_SETTINGS = '/boot/config/plugins/plugin.deck/settings.json';
if ($action === 'settings') {
  $cur = is_file(PDK_SETTINGS) ? (json_decode(file_get_contents(PDK_SETTINGS), true) ?: []) : [];
  if ($_SERVER['REQUEST_METHOD'] === 'POST') {   // Unraid checks csrf_token on every POST before this runs
    $in = json_decode((string)($_POST['settings'] ?? ''), true);
    if (!is_array($in)) out(['error' => 'Bad settings'], 400);
    $names = array_values(array_unique(array_filter(array_map(fn($n) => mb_substr(trim((string)$n), 0, 80), (array)($in['names'] ?? [])), 'strlen')));
    // customCss: the user's own overrides, applied inside Plugin Deck's Shadow DOM only (as style text, never as markup).
    $cur = ['names' => array_slice($names, 0, 20), 'newTab' => !empty($in['newTab']),
            'customCss' => mb_substr(str_replace("\r\n", "\n", (string)($in['customCss'] ?? '')), 0, 65536),
            // colours: auto (Deck style on stock themes, the theme's colours on a custom theme) | deck | theme
            'colours' => in_array($in['colours'] ?? '', ['deck', 'theme'], true) ? $in['colours'] : 'auto'];
    @mkdir(dirname(PDK_SETTINGS), 0755, true);
    if (file_put_contents(PDK_SETTINGS . '.tmp', json_encode($cur, JSON_PRETTY_PRINT)) === false || !rename(PDK_SETTINGS . '.tmp', PDK_SETTINGS)) out(['error' => 'Could not save settings'], 500);
  }
  out(['names' => $cur['names'] ?? [], 'newTab' => !empty($cur['newTab']), 'customCss' => (string)($cur['customCss'] ?? ''),
       'colours' => in_array($cur['colours'] ?? '', ['deck', 'theme'], true) ? $cur['colours'] : 'auto']);
}

// Delete one removed plugin's .plg (Install Plugin tab, Removed plugins). Same as the X in Community
// Applications' Previous Apps: it only deletes Unraid's reinstall copy, nothing else. Only a .plg file
// directly inside /boot/config/plugins-removed can be deleted. POST only (Unraid checks csrf_token).
if ($action === 'deleteremoved') {
  if ($_SERVER['REQUEST_METHOD'] !== 'POST') out(['error' => 'POST only'], 405);
  $file = (string)($_POST['file'] ?? '');
  if (!preg_match('/^[A-Za-z0-9._ -]+\.plg$/', $file) || $file !== basename($file)) out(['error' => 'Bad file name'], 400);
  $dir  = '/boot/config/plugins-removed';
  $path = realpath("$dir/$file");
  if ($path === false || dirname($path) !== $dir || !is_file($path)) out(['error' => 'Not found'], 404);
  if (!@unlink($path)) out(['error' => 'Could not delete the file'], 500);
  out(['ok' => true]);
}

// .plg files on the flash drive that are not installed: plugins removed earlier (Unraid keeps
// them in plugins-removed) and any other .plg lying around, for the Install Plugin tab.
if ($action === 'plgfiles') {
  $installed = [];
  foreach (glob('/var/log/plugins/*.plg') as $l) {
    $installed[strtolower(basename($l, '.plg'))] = true;
    if (($t = @readlink($l)) !== false) $installed[strtolower(basename($t, '.plg'))] = true;
  }
  $ca = ca_index();
  $skip = ['/boot/config/plugins', '/boot/config/plugins-removed', '/boot/config/plugins-nextboot', '/boot/previous', '/boot/.git'];
  $found = [];
  foreach (glob('/boot/config/plugins-removed/*.plg') ?: [] as $f) $found[$f] = 'removed';
  try {
    $it = new RecursiveIteratorIterator(new RecursiveCallbackFilterIterator(
      new RecursiveDirectoryIterator('/boot', FilesystemIterator::SKIP_DOTS),
      function ($cur) use ($skip) { return !($cur->isDir() && in_array($cur->getPathname(), $skip, true)); }
    ));
    $it->setMaxDepth(3);
    foreach ($it as $f) {
      if (count($found) > 400) break;
      if ($f->isFile() && strtolower($f->getExtension()) === 'plg') $found[$f->getPathname()] ??= 'flash';
    }
  } catch (Exception $e) {}
  $list = [];
  foreach ($found as $path => $group) {
    $p = read_plg($path);
    if (!$p) continue;
    $name = $p['name'] ?? basename($path, '.plg');
    if (isset($installed[strtolower($name)]) || isset($installed[strtolower(basename($path, '.plg'))])) continue;
    $url = $p['pluginurl'] ?? '';
    $c = null;
    if ($ca) foreach ($ca['byFile'][strtolower(basename($url ?: $path))] ?? [] as $e) { $c = $e; if (empty($e['Deprecated'])) break; }
    $list[] = [
      'path' => $path, 'group' => $group, 'name' => $name, 'title' => $c['Name'] ?? $name,
      'author' => $p['author'] ?? '', 'version' => $p['version'] ?? '', 'url' => preg_match('#^https?://#', $url) ? $url : null,
      'icon' => $c['Icon'] ?? null, 'overview' => isset($c['Overview']) ? mb_substr(trim(preg_replace('/\[\/?[a-z]+[^\]]*\]/i', '', html_entity_decode($c['Overview'], ENT_QUOTES))), 0, 220) : null,
      'deprecated' => !empty($c['Deprecated']), 'inCA' => (bool)$c, 'when' => filemtime($path),
    ];
  }
  usort($list, fn($a, $b) => [$a['group'] === 'removed' ? 0 : 1, -$a['when']] <=> [$b['group'] === 'removed' ? 0 : 1, -$b['when']]);
  out(['files' => $list]);
}

if ($action === 'changes') {
  $plg = basename((string)($_GET['plg'] ?? ''));
  if (!preg_match('/^[A-Za-z0-9._ -]+\.plg$/', $plg)) out(['error' => 'Bad plugin name'], 400);
  $installed = "/boot/config/plugins/$plg";
  if (!is_file($installed)) out(['error' => 'Plugin not found'], 404);
  $p = read_plg($installed);
  $text = $p['changes'] ?? '';
  // When an upgrade has been downloaded for checking, its changelog includes the new version.
  if (!empty($p['pluginurl'])) {
    $tmp = '/tmp/plugins/' . basename($p['pluginurl']);
    if (is_file($tmp) && ($q = read_plg($tmp)) && strcmp((string)($q['version'] ?? ''), (string)($p['version'] ?? '')) > 0) $text = $q['changes'] ?: $text;
  }
  out(['plg' => $plg, 'changes' => $text]);
}

out(['error' => 'Unknown action'], 400);

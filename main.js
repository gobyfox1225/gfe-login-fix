var https = require('https');
var fs = require('fs');
var path = require('path');
var dns = require('dns');
var child = require('child_process');
var readline = require('readline');

var DOMAINS = ['login.nvgs.nvidia.cn', 'login.nvgs.nvidia.com'];
var DNS_SERVERS = ['114.114.114.114', '223.5.5.5', '8.8.8.8'];
var PORT = 443;

var baseDir = path.dirname(process.execPath);
if (!fs.existsSync(path.join(baseDir, 'shim.js'))) {
  baseDir = __dirname;
}

var certFile = path.join(baseDir, 'certs', 'gfe-login-fix.pfx');
var cerFile = path.join(baseDir, 'certs', 'gfe-login-fix.cer');
var logFile = path.join(baseDir, 'proxy.log');
var hostsPath = process.env.SystemRoot + '\\System32\\drivers\\etc\\hosts';

var shimText = '';
try {
  shimText = fs.readFileSync(path.join(baseDir, 'shim.js'), 'utf8');
} catch (e) {
  shimText = '';
}
var shimScript = '<script>' + shimText + '</script>';

var myDns = new dns.Resolver();
myDns.setServers(DNS_SERVERS);
var ipCache = {};

var menuInput = null;

function writeLog(msg) {
  var line = new Date().toISOString() + ' ' + msg;
  console.log(line);
  try {
    fs.appendFileSync(logFile, line + '\n');
  } catch (e) {}
}

function getIPs(host, done) {
  var saved = ipCache[host];
  var now = Date.now();
  if (saved && now - saved.time < 600000) {
    done(saved.ips);
    return;
  }
  myDns.resolve4(host, function (err, addrs) {
    if (err || !addrs || addrs.length === 0) {
      dns.resolve4(host, function (err2, addrs2) {
        var ips = addrs2 || [];
        ipCache[host] = { time: now, ips: ips };
        done(ips);
      });
    } else {
      ipCache[host] = { time: now, ips: addrs };
      done(addrs);
    }
  });
}

function findCharsetPos(lowerText) {
  var i = lowerText.indexOf('<meta');
  while (i !== -1) {
    var end = lowerText.indexOf('>', i);
    if (end === -1) {
      break;
    }
    var tag = lowerText.slice(i, end + 1);
    if (tag.indexOf('charset') !== -1) {
      return end + 1;
    }
    i = lowerText.indexOf('<meta', end);
  }
  return -1;
}

function injectShim(htmlBuffer) {
  var lower = htmlBuffer.toString('latin1').toLowerCase();
  var pos = findCharsetPos(lower);
  if (pos === -1) {
    var headIndex = lower.indexOf('<head');
    if (headIndex !== -1) {
      var gt = lower.indexOf('>', headIndex);
      if (gt !== -1) {
        pos = gt + 1;
      }
    }
  }
  if (pos === -1) {
    return Buffer.concat([Buffer.from(shimScript), htmlBuffer]);
  }
  var before = htmlBuffer.slice(0, pos);
  var after = htmlBuffer.slice(pos);
  return Buffer.concat([before, Buffer.from(shimScript), after]);
}

function isMyDomain(host) {
  for (var i = 0; i < DOMAINS.length; i++) {
    if (DOMAINS[i] === host) {
      return true;
    }
  }
  return false;
}

function onRequest(req, res) {
  var host = '';
  if (req.headers.host) {
    host = req.headers.host.split(':')[0].toLowerCase();
  }
  writeLog(req.method + ' ' + host + req.url);

  if (!isMyDomain(host)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('gfe-login-fix: unknown host');
    return;
  }

  var parts = [];
  req.on('data', function (c) {
    parts.push(c);
  });
  req.on('end', function () {
    var body = Buffer.concat(parts);
    getIPs(host, function (ips) {
      if (ips.length === 0) {
        writeLog('  dns 解析失败: ' + host);
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('gfe-login-fix: dns failed');
        return;
      }
      tryServer(req, res, host, body, ips, 0);
    });
  });
}

function tryServer(req, res, host, body, ips, tryCount) {
  if (tryCount >= ips.length) {
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('gfe-login-fix: all servers failed');
    return;
  }

  var headers = {};
  for (var key in req.headers) {
    headers[key] = req.headers[key];
  }
  headers.host = host;
  headers['accept-encoding'] = 'identity';
  if (body.length > 0) {
    headers['content-length'] = body.length;
  }

  var options = {
    host: ips[tryCount],
    port: 443,
    servername: host,
    path: req.url,
    method: req.method,
    headers: headers
  };

  var upReq = https.request(options, function (upRes) {
    var code = upRes.statusCode;
    var type = upRes.headers['content-type'] || '';

    if (code === 403 && tryCount + 1 < ips.length) {
      upRes.resume();
      writeLog('  <- 403 来自 ' + ips[tryCount] + ', 换下一个 ip 再试');
      tryServer(req, res, host, body, ips, tryCount + 1);
      return;
    }
    writeLog('  <- ' + code + ' ' + type);

    if (type.indexOf('text/html') === -1) {
      res.writeHead(code, upRes.headers);
      upRes.pipe(res);
      return;
    }

    var chunks = [];
    upRes.on('data', function (c) {
      chunks.push(c);
    });
    upRes.on('end', function () {
      var raw = Buffer.concat(chunks);
      var fixed = injectShim(raw);
      var outHeaders = {};
      for (var key in upRes.headers) {
        outHeaders[key] = upRes.headers[key];
      }
      outHeaders['content-length'] = fixed.length;
      delete outHeaders['content-encoding'];
      delete outHeaders['transfer-encoding'];
      res.writeHead(code, outHeaders);
      res.end(fixed);
      writeLog('  <- html 已注入补丁 ' + raw.length + ' -> ' + fixed.length + ' 字节');
    });
  });

  upReq.on('error', function (e) {
    writeLog('  上游连接出错: ' + e.message);
    tryServer(req, res, host, body, ips, tryCount + 1);
  });

  if (body.length > 0) {
    upReq.write(body);
  }
  upReq.end();
}

function isAdmin() {
  try {
    child.execSync('net session', { stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function runAsAdmin(arg) {
  var exe = process.execPath;
  console.log('正在请求管理员权限...');
  child.exec('powershell -NoProfile -Command "Start-Process -FilePath \'' + exe + '\' -ArgumentList \'' + arg + '\' -Verb RunAs"');
  process.exit(0);
}

function waitForEnter(msg, done) {
  var input = readline.createInterface({ input: process.stdin, output: process.stdout });
  input.question(msg, function () {
    input.close();
    if (done) {
      done();
    } else {
      process.exit(0);
    }
  });
}

function cleanHostLines(lines) {
  var keep = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf('gfe-login-fix') !== -1) {
      continue;
    }
    if (line.indexOf('127.0.0.1') !== -1 && line.indexOf('login.nvgs.nvidia') !== -1) {
      continue;
    }
    keep.push(line);
  }
  while (keep.length > 0 && keep[keep.length - 1].trim() === '') {
    keep.pop();
  }
  return keep;
}

function updateHosts() {
  fs.copyFileSync(hostsPath, hostsPath + '.gfe-login-fix.bak');
  var text = fs.readFileSync(hostsPath, 'utf8');
  var keep = cleanHostLines(text.split(/\r?\n/));
  keep.push('# gfe-login-fix');
  keep.push('127.0.0.1 ' + DOMAINS[0]);
  keep.push('127.0.0.1 ' + DOMAINS[1]);
  fs.writeFileSync(hostsPath, keep.join('\r\n') + '\r\n');
  console.log('hosts 已更新(备份存在 hosts.gfe-login-fix.bak)');
}

function flushDns() {
  child.exec('ipconfig /flushdns', function () {});
}

function findCert(done) {
  var cmd = 'powershell -NoProfile -Command "(Get-ChildItem Cert:\\LocalMachine\\My | Where-Object { $_.Subject -like \'*GFE Login Fix*\' } | Select-Object -First 1).Thumbprint"';
  child.exec(cmd, function (err, out) {
    var tp = (out || '').trim();
    done(tp);
  });
}

function createCert(done) {
  var cmd = 'powershell -NoProfile -Command "(New-SelfSignedCertificate -Subject \'CN=GFE Login Fix Local\' -DnsName \'' + DOMAINS[0] + '\',\'' + DOMAINS[1] + '\' -CertStoreLocation Cert:\\LocalMachine\\My -KeyExportPolicy Exportable -KeySpec KeyExchange -NotAfter (Get-Date).AddYears(5)).Thumbprint"';
  child.exec(cmd, function (err, out) {
    var tp = (out || '').trim();
    if (tp === '') {
      console.log('生成证书失败: ' + (err ? err.message : '未知错误'));
      process.exit(1);
    }
    console.log('证书已生成: ' + tp);
    done(tp);
  });
}

function exportCerts(tp, done) {
  var cmd = 'powershell -NoProfile -Command "$p = ConvertTo-SecureString -String \'gfe-login-fix\' -Force -AsPlainText; Export-PfxCertificate -Cert Cert:\\LocalMachine\\My\\' + tp + ' -FilePath \'' + certFile + '\' -Password $p | Out-Null; Export-Certificate -Cert Cert:\\LocalMachine\\My\\' + tp + ' -FilePath \'' + cerFile + '\' | Out-Null"';
  child.exec(cmd, function (err) {
    if (err) {
      console.log('导出证书失败: ' + err.message);
      process.exit(1);
    }
    console.log('证书已导出到 certs 文件夹');
    done();
  });
}

function trustCert(done) {
  var cmd = 'certutil -addstore -f Root "' + cerFile + '"';
  child.exec(cmd, function (err, out) {
    if (err) {
      console.log('添加系统信任失败: ' + err.message);
      process.exit(1);
    }
    console.log('证书已加入系统信任');
    done();
  });
}

function createAutostart(done) {
  var cmd = 'schtasks /Create /TN GfeLoginFix /TR "\\"' + process.execPath + '\\" start" /SC ONLOGON /RL LIMITED /F';
  child.exec(cmd, function (err, out) {
    if (err) {
      console.log('创建开机自启失败: ' + ((out || '') + err.message).trim());
    } else {
      console.log('开机自启已创建, 代理开机自动启动');
    }
    done();
  });
}

function doInstall(done) {
  console.log('正在安装, 请稍等...');
  updateHosts();
  if (!fs.existsSync(path.join(baseDir, 'certs'))) {
    fs.mkdirSync(path.join(baseDir, 'certs'));
  }
  findCert(function (tp) {
    if (tp !== '') {
      console.log('发现已有证书, 直接复用: ' + tp);
      exportCerts(tp, function () {
        trustCert(function () {
          createAutostart(function () {
            flushDns();
            console.log('');
            console.log('安装完成.');
            done();
          });
        });
      });
    } else {
      createCert(function (tp2) {
        exportCerts(tp2, function () {
          trustCert(function () {
            createAutostart(function () {
              flushDns();
              console.log('');
              console.log('安装完成.');
              done();
            });
          });
        });
      });
    }
  });
}

function doUninstall(done) {
  var text = fs.readFileSync(hostsPath, 'utf8');
  var keep = cleanHostLines(text.split(/\r?\n/));
  fs.writeFileSync(hostsPath, keep.join('\r\n'));
  console.log('hosts 里的条目已删除');
  var cmd = 'powershell -NoProfile -Command "Get-ChildItem Cert:\\LocalMachine\\Root, Cert:\\LocalMachine\\My | Where-Object { $_.Subject -like \'*GFE Login Fix*\' } | Remove-Item"';
  child.exec(cmd, function () {
    console.log('证书已删除');
    child.exec('schtasks /Delete /TN GfeLoginFix /F', function () {
      console.log('开机自启已删除(如果之前建过)');
      flushDns();
      console.log('');
      console.log('卸载完成.');
      done();
    });
  });
}

function start() {
  if (shimText === '') {
    console.log('找不到 shim.js, 它必须和 exe 放在同一个文件夹里.');
    process.exit(1);
  }
  if (!fs.existsSync(certFile)) {
    console.log('找不到证书, 先在菜单里选 1 安装一次.');
    process.exit(1);
  }

  var options = {
    pfx: fs.readFileSync(certFile),
    passphrase: 'gfe-login-fix'
  };
  var server = https.createServer(options, onRequest);

  server.on('error', function (e) {
    console.log('代理启动失败: ' + e.message);
    if (e.code === 'EACCES' || e.code === 'EADDRINUSE') {
      console.log('443 端口被别的程序占了, 先把占用它的程序关掉.');
    }
    process.exit(1);
  });

  server.listen(PORT, '127.0.0.1', function () {
    writeLog('代理已启动, 监听 127.0.0.1:' + PORT);
    console.log('代理已启动, 登录 GeForce Experience 期间别关这个窗口.');
  });
}

function doCheck(done) {
  getIPs(DOMAINS[0], function (ips1) {
    console.log('dns ' + DOMAINS[0] + ' -> ' + ips1.join(', '));
    getIPs(DOMAINS[1], function (ips2) {
      console.log('dns ' + DOMAINS[1] + ' -> ' + ips2.join(', '));

      if (ips1.length === 0) {
        console.log('dns 解析失败, 跳过代理检查');
        done();
        return;
      }

      var options = {
        host: '127.0.0.1',
        port: PORT,
        servername: DOMAINS[0],
        path: '/v1/login?preferred_nvidia=true&context=Initial&theme=Dark&locale=zh-CN&prompt=login',
        method: 'GET',
        headers: { host: DOMAINS[0] },
        rejectUnauthorized: false
      };

      var req = https.request(options, function (res) {
        var chunks = [];
        res.on('data', function (c) {
          chunks.push(c);
        });
        res.on('end', function () {
          var body = Buffer.concat(chunks);
          console.log('代理返回 http ' + res.statusCode + ', ' + body.length + ' 字节');
          if (body.toString('utf8').indexOf('GFE_LOGIN_FIX_SHIM') !== -1) {
            console.log('补丁注入正常');
          } else {
            console.log('补丁没有注入进去');
          }
          done();
        });
      });

      req.on('error', function (e) {
        console.log('代理连接失败: ' + e.message);
        if (e.message.indexOf('ECONNREFUSED') !== -1) {
          console.log('代理没有在运行, 先在菜单里选 2 启动它.');
        }
        done();
      });

      req.end();
    });
  });
}

function printDns(host) {
  myDns.resolve4(host, function (err, addrs) {
    if (err) {
      console.log(host + ' 公共 dns: 解析失败');
    } else {
      console.log(host + ' 公共 dns: ' + addrs.join(', '));
    }
  });
  dns.resolve4(host, function (err2, addrs2) {
    if (err2) {
      console.log(host + ' 系统 dns: 解析失败');
    } else {
      console.log(host + ' 系统 dns: ' + addrs2.join(', '));
    }
  });
}

function showDns() {
  printDns(DOMAINS[0]);
  printDns(DOMAINS[1]);
}

function showMenu() {
  if (menuInput === null) {
    menuInput = readline.createInterface({ input: process.stdin, output: process.stdout });
  }
  console.log('gfe-login-fix');
  console.log('VER 1.0 作者 GOBYFOX1225 ');
  console.log('若有bug,请联系 gobyfox1225@outlook.com ');
  console.log('1. 安装 (安装 gfe-login-fix 相关内容,需要 Administrator 权限)');
  console.log('2. 启动代理 (登录 GeForce Experience 时代理必须在运行,开机自启没跑起来时用它手动启动)');
  console.log('3. 自检 (检查有没有装好)');
  console.log('4. 卸载 (把与 gfe-login-fix 的相关内容删除,需要 Administrator 权限)');
  console.log('0. 退出 (退出工具)');
  menuInput.question('输入一个以上数字,按 Enter 确定', function (answer) {
    if (answer === '1') {
      if (isAdmin()) {
        doInstall(function () {
          showMenu();
        });
      } else {
        runAsAdmin('install');
      }
    } else if (answer === '2') {
      start();
    } else if (answer === '3') {
      doCheck(function () {
        showMenu();
      });
    } else if (answer === '4') {
      if (isAdmin()) {
        doUninstall(function () {
          showMenu();
        });
      } else {
        runAsAdmin('uninstall');
      }
    } else if (answer === '0') {
      process.exit(0);
    } else {
      showMenu();
    }
  });
}

var action = '';
if (process.argv.length > 2) {
  action = process.argv[2];
}

if (action === 'start') {
  start();
} else if (action === 'install') {
  if (isAdmin()) {
    doInstall(function () {
      waitForEnter('按 Enter 关闭这个窗口: ');
    });
  } else {
    console.log('需要 Administrator 权限.');
    console.log('右键 gfe-login-fix_amd64.exe 选 "以管理员身份运行".');
    process.exit(1);
  }
} else if (action === 'uninstall') {
  if (isAdmin()) {
    doUninstall(function () {
      waitForEnter('按回车关闭这个窗口: ');
    });
  } else {
    console.log('需要 Administrator 权限.');
    console.log('右键 gfe-login-fix_amd64.exe 选 "以管理员身份运行".');
    process.exit(1);
  }
} else if (action === 'check') {
  doCheck(function () {});
} else if (action === 'dns') {
  showDns();
} else {
  showMenu();
}

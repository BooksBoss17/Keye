"""Native update protocol and installer transactions with a disposable test key."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

DESKTOP = Path(__file__).resolve().parents[1]/'desktop'


class ReleaseUpdates(unittest.TestCase):
    def test_update_progress_for_current_and_legacy_runners(self):
        runner=(DESKTOP/'setup/UpdateRunner.cs').read_text('utf-8-sig')
        setup=(DESKTOP/'setup/studio.iss').read_text('utf-8-sig')
        self.assertIn('/VERYSILENT /KEYEUPDATE=1',runner)
        wizard=setup.split('procedure InitializeWizard;',1)[1].split('function HtmlpptNeedsDefault',1)[0]
        for item in ('if not WizardSilent then exit', '{param:KEYEUPDATE|0}',
                     "CheckForMutexes('Keye.Desktop.Updating')", 'UpdateForm.Show'):
            self.assertIn(item,wizard)
        self.assertIn("ShowUpdateStage(0, '更新未完成",setup)
        self.assertLess(setup.index('VerifyPrograms;',setup.index('procedure CurStepChanged')),
                        setup.index('ShowUpdateStage(5,'))

    def test_notify_and_install_are_separate(self):
        text=(DESKTOP/'Updates.cs').read_text('utf-8-sig')
        self.assertIn('MessageBoxDefaultButton.Button2', text)
        self.assertNotIn('Process.Start',text.split('internal bool StartInstaller()')[0])
        protocol=(DESKTOP/'UpdateProtocol.cs').read_text('utf-8-sig')
        self.assertRegex(protocol,r'const string Modulus = "[A-Za-z0-9+/]{512}";')
        self.assertIn('https://github.com/BooksBoss17/Keye/releases/',protocol)
        self.assertNotIn('FromXmlString',protocol)
        self.assertNotIn('KEYE_UPDATE_PUBLIC_MODULUS',protocol)

    @unittest.skipUnless(os.name=='nt','Windows .NET Framework')
    def test_native_updater(self):
        csc=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        with tempfile.TemporaryDirectory() as temp:
            work=Path(temp)
            protocol=(DESKTOP/'UpdateProtocol.cs').read_text('utf-8-sig')
            copy=work/'Protocol.cs'
            copy.write_text(protocol.replace('const string Modulus =','static string Modulus ='),encoding='utf-8')
            exe=work/'update-tests.exe'
            args=[csc,'/nologo','/utf8output','/codepage:65001','/platform:x64','/main:UpdateChecks',
                  '/reference:System.Web.Extensions.dll','/reference:System.Windows.Forms.dll',
                  '/out:'+str(exe),copy,DESKTOP/'UpdateDownload.cs',DESKTOP/'Updates.cs',
                  DESKTOP/'setup/UpdateRunner.cs',Path(__file__).with_name('UpdateChecks.cs')]
            for cmd in (args,[exe,work]):
                run=subprocess.run(cmd,cwd=work,timeout=75,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
                self.assertEqual(run.returncode,0,run.stdout.decode('utf8','replace')[-1800:])
            self.assertGreaterEqual(run.stdout.count(b"PASS "),28)

    @unittest.skipUnless(os.name=='nt','Windows .NET Framework')
    def test_guarded_file_switch(self):
        csc=Path(os.environ['WINDIR'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        with tempfile.TemporaryDirectory() as temp:
            work=Path(temp)
            guard=(DESKTOP/'setup/UpgradeGuard.cs').read_text(encoding='utf-8-sig')
            # Inject a deterministic access denial only in the test assembly.
            call='File.Replace(next,dest,'
            self.assertEqual(guard.count(call),1)
            source=work/'UpgradeGuard.cs'
            guard=guard.replace(call,'UpgradeGuardChecks.Replace(next,dest,')
            for needle,callback in [('            ValidateNew();','UpgradeGuardChecks.Scan(null);'),
                                    ('File.Replace(temp,dest,retired);','UpgradeGuardChecks.Scan(dest);')]:
                self.assertEqual(guard.count(needle),1)
                guard=guard.replace(needle,needle+callback)
            source.write_text(guard,encoding='utf-8')
            exe=work/'guard-test.exe'
            args=[csc,'/nologo','/utf8output','/codepage:65001','/platform:x64','/define:GUARD_TEST',
                  '/reference:System.Web.Extensions.dll','/out:'+str(exe),source,
                  Path(__file__).with_name('UpgradeGuardChecks.cs')]
            for cmd in (args,[exe,work]):
                p=subprocess.run(cmd,cwd=work,timeout=60,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
                self.assertEqual(p.returncode,0,p.stdout.decode('utf8','replace')[-1800:])
            self.assertGreaterEqual(p.stdout.count(b'PASS '),24)

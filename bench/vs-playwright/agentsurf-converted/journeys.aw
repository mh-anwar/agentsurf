# Converted from playwright/journeys.spec.ts by agentsurf test --from-playwright.
# Then filled by hand where it left a TODO: each "# TODO:" line is kept as the converter wrote it and the
# line after it, marked "# filled by hand", is what replaces it. Steps without the mark are the converter's.
# filled by hand: playwright.config.ts gives expect() 10 s (the converter reads only the spec)
# expect-timeout: 10

## sign in, wrong password, sign out
# setup: import app/world.mjs#makeWorld
open('/login')
fill('Email', '${email}')
fill('Password', 'not-the-password')
click('Sign in', role='button')
expect(role='alert', text='Wrong email or password.')
expect(url='/login')
fill('Email', '${email}')
fill('Password', '${password}')
click('Sign in', role='button')
expect('Today', role='heading', level=1)
click('Sign out', role='button')
expect(url='/login')
open('/home')
expect(url='/login')
expect('Sign in to Tock', role='heading', level=1)

## staff cannot open the bug reports
# setup: import app/world.mjs#makeWorld
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/admin/reports')
expect('Not allowed', role='heading', level=1)

## report a problem: staff sends, instructor reads
# setup: import app/world.mjs#makeWorld
# step: staff sends a report from the top bar
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/students')
click('Report a problem', role='button')
expect(role='textbox', name='What went wrong', in='dialog:Report a problem', focused=1)
click('Send report', role='button', in='dialog:Report a problem')
expect('Your report was sent.')
expect(role='dialog', name='Report a problem', hidden=1)
click('Report a problem', role='button')
fill('What went wrong', 'The history page froze ${sid}', role='textbox', in='dialog:Report a problem')
click('Send report', role='button', in='dialog:Report a problem')
expect('Your report was sent.')
expect(role='dialog', name='Report a problem', hidden=1)
# step: instructor reads it
# TODO: await signInAs(context, world.admin_sid, baseURL!);
profile(file='${admin_profile}')  # filled by hand
open('/admin/reports')
expect('Bug reports', role='heading', level=1)
expect('The history page froze ${sid}')

## add a student
# setup: import app/world.mjs#makeWorld
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/students')
expect('0 students')
click('Add student', role='button')
expect(role='alert', text='Name is required')
fill('Student name', 'Ada Lovelace')
select('Grade', '3')
click('Add student', role='button')
expect(role='row', name='Ada Lovelace 3')
expect('1 student', exact=1)
reload()
expect(role='row', name='Ada Lovelace 3')
expect(console=0, requests=0, all=1)

## instructor picks the kiosk way; Clock in shows only the code
# setup: import app/world.mjs#makeWorld
# TODO: await signInAs(context, world.admin_sid, baseURL!);
profile(file='${admin_profile}')  # filled by hand
open('/settings')
check('Showing their code to the kiosk', role='radio')
expect('Saved. Staff see the new way')
reload()
expect(role='radio', name='Showing their code to the kiosk', checked=1)
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/scan')
expect(role='textbox', name='Clock-in code')
expect(css='body', text='/New code in [12]:\d\d/')
expect(role='region', name='QR code scanner', n=0)

## parent signs up with an emailed code
# TODO: const email = `parent-${Date.now()}-${Math.random().toString(36).slice(2)}@test.example`;  (the steps below use ${email}: a # setup: line or exec('…', as='email') sets it)
exec('echo parent-$(date +%s%N)-$$@test.example', as='email')  # filled by hand
open('/signup')
fill('Your email', '${email}')
click('Send me a code', role='button')
expect('Check your email')
mail(to='${email}', subject='Your Tock code', wait=15, api='${base}/mailpit')
# (expect(mail.Subject).toBe("Your Tock code"): subject= on mail(...) above)
fill('Code', '${mail.code}')
click('Create account', role='button')
expect('Welcome, Pat Parent', role='heading', level=1)

## kiosk without a camera takes an uploaded photo
# setup: import app/world.mjs#makeWorld
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/kiosk')
upload('Card photo', 'app/card.png')
expect(role='status', text='Photo received: card.png (70 bytes)')

## design sweep at 390px
# setup: import app/world.mjs#makeWorld
# filled by hand: checkDesign() after every page (its TODO lines below), as an after-open hook; tap targets only at the touch width, as checkDesign({ touch })
# after-open: expect(role='heading', level=1); expect(overflow=0, requests=0, console=0, axe=0, impact='serious', disable='color-contrast', audit='target24')
emulate(390, 844)
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/home')
# TODO: await checkDesign(page, `${path} at ${width}`, errors, { touch });  (inside a loop: once for each of its 4 values)
expect(same='menus', of='nav [data-menu]')
open('/students')
expect(same='menus', of='nav [data-menu]')
open('/settings')
expect(same='menus', of='nav [data-menu]')
open('/kiosk')
expect(same='menus', of='nav [data-menu]')
# (expect.soft(menus[path], `menu on ${path}`).toEqual(menus[PAGES[0]]): expect(same='menus') above compares them, over every test of the run that records 'menus')
# TODO: await signInAs(context, world.admin_sid, baseURL!);
profile(file='${admin_profile}')  # filled by hand
open('/admin/reports')
# TODO: await checkDesign(page, `/admin/reports at ${width}`, errors, { touch });

## design sweep at 1440px
# setup: import app/world.mjs#makeWorld
# filled by hand: checkDesign() after every page (its TODO lines below), as an after-open hook; tap targets only at the touch width, as checkDesign({ touch })
# after-open: expect(role='heading', level=1); expect(overflow=0, requests=0, console=0, axe=0, impact='serious', disable='color-contrast')
emulate(1440, 900)
# TODO: await signInAs(context, world.sid, baseURL!);
profile(file='${profile}')  # filled by hand
open('/home')
# TODO: await checkDesign(page, `${path} at ${width}`, errors, { touch });  (inside a loop: once for each of its 4 values)
expect(same='menus', of='nav [data-menu]')
open('/students')
expect(same='menus', of='nav [data-menu]')
open('/settings')
expect(same='menus', of='nav [data-menu]')
open('/kiosk')
expect(same='menus', of='nav [data-menu]')
# (expect.soft(menus[path], `menu on ${path}`).toEqual(menus[PAGES[0]]): expect(same='menus') above compares them, over every test of the run that records 'menus')
# TODO: await signInAs(context, world.admin_sid, baseURL!);
profile(file='${admin_profile}')  # filled by hand
open('/admin/reports')
# TODO: await checkDesign(page, `/admin/reports at ${width}`, errors, { touch });

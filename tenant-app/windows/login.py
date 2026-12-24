"""Open this site's login page. Read only its own Windows generic credential."""
import ctypes as ct
import ctypes.wintypes as wt
import webbrowser
import sys
import os
from tkinter import Tk, Label, Button, Frame, Entry, messagebox

SITE=os.environ.get("SUANCE_URL","http://127.0.0.1:3867/")
TARGET=os.environ.get("SUANCE_CRED_TARGET","Suance-Web")

class Credential(ct.Structure):
    _fields_=[('flags',wt.DWORD),('type',wt.DWORD),('name',wt.LPWSTR),
              ('comment',wt.LPWSTR),('written',wt.FILETIME),('length',wt.DWORD),
              ('blob',wt.LPVOID),('persist',wt.DWORD),('count',wt.DWORD),
              ('attributes',wt.LPVOID),('alias',wt.LPWSTR),('user',wt.LPWSTR)]

def read_password():
    pointer=ct.POINTER(Credential)()
    if not ct.windll.advapi32.CredReadW(TARGET,1,0,ct.byref(pointer)):
        raise RuntimeError("当前 Windows 用户未保存本站密码。请在凭据管理器中核对 "+TARGET)
    try:
        return ct.string_at(pointer.contents.blob,pointer.contents.length).decode('utf-16le')
    finally:
        ct.windll.advapi32.CredFree(pointer)

def show():
    root=Tk()
    root.title('算策 · 本机登录')
    root.resizable(False,False)
    root.configure(bg='white',padx=25,pady=23)
    try:
        password=read_password()
    except RuntimeError as e:
        messagebox.showerror('登录信息',str(e))
        root.destroy()
        return
    Label(root,text='算策  /  计算行销工作台',font=('Microsoft YaHei UI',15,'bold'),fg='#16409c',bg='white').pack(anchor='w')
    Label(root,text='打开网站后，在访问密码框中按 Ctrl + V 登录。',font=('Microsoft YaHei UI',10),bg='white').pack(anchor='w',pady=10)
    entry=Entry(root,show='●',width=36,font=('Consolas',12))
    entry.insert(0,password)
    entry.configure(state='readonly')
    entry.pack(fill='x')
    frame=Frame(root,bg='white')
    frame.pack(pady=14,fill='x')
    info=Label(root,text='只读取本机保存的本站密码。',fg='#667790',bg='white',font=('Microsoft YaHei UI',9))
    info.pack(anchor='w')
    copied=False
    handle=None
    def clear():
        nonlocal copied
        try:
            if copied and root.clipboard_get()==password:
                root.clipboard_clear()
        except Exception:
            pass
        copied=False
        info.configure(text='复制窗口已结束。')
    def visit():
        nonlocal copied,handle
        if handle:
            root.after_cancel(handle)
        root.clipboard_clear()
        root.clipboard_append(password)
        copied=True
        info.configure(text='已复制，45 秒后清空当前剪贴板。请勿开启剪贴板同步。')
        handle=root.after(45000,clear)
        webbrowser.open(SITE)
    def toggle():
        entry.configure(show='' if entry.cget('show') else '●')
        reveal.configure(text='显示密码' if entry.cget('show') else '隐藏密码')
    def close():
        clear()
        root.destroy()
    reveal=Button(frame,text='显示密码',command=toggle,font=('Microsoft YaHei UI',10),relief='flat',padx=12,pady=6)
    reveal.pack(side='left')
    Button(frame,text='复制密码并打开网站',command=visit,font=('Microsoft YaHei UI',10),bg='#265cd9',fg='white',relief='flat',padx=14,pady=6).pack(side='right')
    root.protocol('WM_DELETE_WINDOW',close)
    root.mainloop()

if __name__=='__main__':
    if '--check' in sys.argv:
        if not read_password():
            raise RuntimeError('未找到网站登录信息')
        print('Credential available')
    else:
        show()

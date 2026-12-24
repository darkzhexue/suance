"""Insert only into an unambiguous, existing HTTPS site with a fallback handle."""
import re, sys, pathlib, ipaddress

def render(original, host):
    host = str(ipaddress.IPv4Address(host))
    if '# compute-hub begin' in original or '/compute' in original:
        raise ValueError('已有相关路径，请核对当前路由')
    lines = original.splitlines(keepends=True)
    starts = [i for i,line in enumerate(lines) if re.match(r'^https://' + re.escape(host) + r'(?::443)?\s*\{\s*(?:#.*)?$',line)]
    if len(starts)!=1:
        raise ValueError('未找到唯一的显式 HTTPS 站点，未写入配置')
    start=starts[0]
    end=next(i for i in range(start+1,len(lines)) if re.match(r'^}\s*(?:#.*)?$',lines[i]))
    indices=[i for i in range(start+1,end) if re.match(r'^\s+handle\s*\{',lines[i])]
    if len(indices)!=1:
        raise ValueError('未找到唯一默认 handle，未写入配置')
    target=indices[0]
    indent=lines[target][:len(lines[target])-len(lines[target].lstrip())]
    fragment=pathlib.Path(__file__).with_name('Caddyfile.fragment').read_text()
    lines.insert(target,''.join(indent+l+'\n' for l in fragment.splitlines()))
    return ''.join(lines)

if __name__ == '__main__':
    sys.stdout.write(render(sys.stdin.read(),sys.argv[1]))

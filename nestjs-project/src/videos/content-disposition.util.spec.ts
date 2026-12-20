import { attachmentContentDisposition } from './content-disposition.util';

describe('attachmentContentDisposition', () => {
  it('should keep a plain ASCII filename in both parameters', () => {
    expect(attachmentContentDisposition('My Clip.mp4')).toBe(
      `attachment; filename="My Clip.mp4"; filename*=UTF-8''My%20Clip.mp4`,
    );
  });

  it('should replace non-ASCII characters in the fallback and percent-encode them in filename*', () => {
    expect(attachmentContentDisposition('vídeo.mp4')).toBe(
      `attachment; filename="v_deo.mp4"; filename*=UTF-8''v%C3%ADdeo.mp4`,
    );
  });

  it('should neutralize quotes and backslashes that would break the header', () => {
    const header = attachmentContentDisposition('a"b\\c.mp4');

    expect(header).toContain('filename="a_b_c.mp4"');
    expect(header).toContain(`filename*=UTF-8''a%22b%5Cc.mp4`);
  });
});
